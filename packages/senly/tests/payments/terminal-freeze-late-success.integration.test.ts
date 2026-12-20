import { setDefaultTimeout } from "bun:test";

import { generateTriggers } from "@senly/schema/engine";
import {
	CollectionMethod,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
	RefundStatus,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { cancelPaymentIntent } from "@/core/api/routes/payment-intents/index";
import { senlySchema } from "@/core/db/schema";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { createQueues } from "@/core/queue/queues/queue.config";
import { handlePaymentCallbackDurable } from "@/core/queue/workers/payments";
import type { PaymentContext } from "@/core/types/context";
import type {
	InternalQueues,
	PaymentCallbackJobData,
} from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

interface ProviderMetadataRow {
	provider_receipt_number?: string;
}

describe.skipIf(skip !== null)(
	"late M-PESA results on a database migrated with the terminal-freeze trigger (real PostgreSQL)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			await kit.pool.query(
				generateTriggers({ dialect: "postgres", schema: senlySchema }).sql.join(
					"\n",
				),
			);
			redis = await createTestRedis();
			queues = createQueues({
				connection: redis.connection,
				prefix: `test-freeze-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
			context = partialFake<PaymentContext>({
				options: partialFake<PaymentContext["options"]>({
					version: DEFAULT_VERSION,
				}),
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: queues,
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				logger: partialFake<PaymentContext["logger"]>({
					info: () => {},
					warn: () => {},
					error: () => {},
				}),
			});
		}, 120_000);

		afterAll(async () => {
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await redis?.teardown();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await queues.payment.obliterate({ force: true });
		});

		let seq = 0;
		const seedCustomer = async () => {
			seq += 1;
			return kit.internalAdapter.createCustomer({
				email: `freeze-${Date.now()}-${seq}@example.com`,
				first_name: "Wanjiru",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
		};

		const seedOpenInvoice = async (customerId: string, total: number) => {
			const invoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customerId,
				collection_method: CollectionMethod.SEND_INVOICE,
			});
			await kit.pool.query(
				`update invoices
				   set status = 'OPEN', subtotal = $1, total = $1, amount_due = $1,
				       finalized_at = now(), updated_at = now(), number = $3
				 where id = $2`,
				[total, stripPrefix(invoice.id), `INV-FRZ-${seq}`],
			);
			return stripPrefix(invoice.id);
		};

		const seedIntent = async (
			customer: { id: string; phone_number?: string | null },
			invoiceId: string,
			amount: number,
			status: PaymentIntentStatus,
		) => {
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount,
				currency: Currency.KES,
				phone_number: customer.phone_number ?? "+254700000000",
				customer_id: customer.id,
				provider: "DARAJA",
				invoice_id: invoiceId,
			});
			await kit.pool.query(
				"update payment_intents set status = $2, canceled_at = $3 where id = $1",
				[
					stripPrefix(intent.id),
					status,
					status === PaymentIntentStatus.CANCELED ? new Date() : null,
				],
			);
			await kit.pool.query(
				"update invoices set payment_intent_id = $2 where id = $1",
				[invoiceId, stripPrefix(intent.id)],
			);
			return stripPrefix(intent.id);
		};

		const success = (
			intentId: string,
			amount: number,
		): PaymentCallbackJobData => ({
			provider: "DARAJA",
			provider_account_id: "600000",
			payment_intent_id: intentId,
			provider_transaction_id: `ws_CO_${intentId}`,
			provider_event_id: `EVT_${intentId}`,
			provider_event_payload_hash: `hash_${intentId}`,
			result_code: 0,
			result_description: "The service request is processed successfully.",
			amount,
		});

		const callback = (data: PaymentCallbackJobData) =>
			handlePaymentCallbackDurable(
				data,
				context,
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
			);

		const intentRow = async (intentId: string) => {
			const { rows } = await kit.pool.query<{
				status: string;
				provider_metadata: ProviderMetadataRow | null;
			}>(
				"select pi.status, a.raw as provider_metadata from payment_intents pi left join payment_attempts a on a.id = pi.latest_attempt_id where pi.id = $1",
				[intentId],
			);
			return rows[0];
		};

		const invoiceRow = async (invoiceId: string) => {
			const { rows } = await kit.pool.query<{
				status: string;
				amount_paid: string;
			}>("select status, amount_paid from invoices where id = $1", [invoiceId]);
			return (
				rows[0] && { ...rows[0], amount_paid: Number(rows[0].amount_paid) }
			);
		};

		const ledgerRows = async (intentId: string) => {
			const { rows } = await kit.pool.query<{ n: number }>(
				"select count(*)::int as n from ledger_entries where source_type = 'payment_intent' and source_id = $1",
				[intentId],
			);
			return rows[0]?.n ?? 0;
		};

		const refundsFor = async (intentId: string) => {
			const { rows } = await kit.pool.query<{
				amount: number;
				status: string;
			}>("select amount, status from refunds where payment_intent_id = $1", [
				intentId,
			]);
			return rows;
		};

		test("a late M-PESA success for an intent canceled while its prompt was open is captured and pays the invoice", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedOpenInvoice(customer.id, 3000);
			const intentId = await seedIntent(
				customer,
				invoiceId,
				3000,
				PaymentIntentStatus.CANCELED,
			);

			const outcome = await callback(success(intentId, 3000)).then(
				() => "settled",
				(error: Error) => String(error.cause),
			);

			expect(outcome).toBe("settled");
			expect((await intentRow(intentId))?.status).toBe(
				PaymentIntentStatus.SUCCEEDED,
			);
			expect(await ledgerRows(intentId)).toBeGreaterThan(0);
			expect(await invoiceRow(invoiceId)).toMatchObject({
				status: InvoiceStatus.PAID,
				amount_paid: 3000,
			});
		});

		test("a late M-PESA success for a canceled intent whose invoice was voided is refunded in full", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedOpenInvoice(customer.id, 3000);
			const intentId = await seedIntent(
				customer,
				invoiceId,
				3000,
				PaymentIntentStatus.CANCELED,
			);
			await kit.pool.query(
				"update invoices set status = 'VOID', voided_at = now() where id = $1",
				[invoiceId],
			);

			await callback(success(intentId, 3000)).catch(() => {});

			expect(await refundsFor(intentId)).toMatchObject([
				{ amount: 3000, status: RefundStatus.PROCESSING },
			]);
		});

		test("a second success callback carrying the M-PESA receipt is recorded on an intent the status query settled without storing the unverified receipt", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedOpenInvoice(customer.id, 3000);
			const intentId = await seedIntent(
				customer,
				invoiceId,
				3000,
				PaymentIntentStatus.PROCESSING,
			);
			await callback(success(intentId, 3000));
			expect((await intentRow(intentId))?.status).toBe(
				PaymentIntentStatus.SUCCEEDED,
			);

			const outcome = await callback({
				...success(intentId, 3000),
				provider_event_id: `EVT_RECEIPT_${intentId}`,
				provider_receipt_number: "TK91ABCDEF",
			}).then(
				() => "recorded",
				(error: Error) => String(error.cause),
			);

			expect(outcome).toBe("recorded");
			expect((await intentRow(intentId))?.provider_metadata).not.toHaveProperty(
				"provider_receipt_number",
			);
		});

		test("a payment the customer completes after the merchant canceled the open prompt through the API is captured once", async () => {
			const customer = await seedCustomer();
			const invoiceId = await seedOpenInvoice(customer.id, 3000);
			const intentId = await seedIntent(
				customer,
				invoiceId,
				3000,
				PaymentIntentStatus.PROCESSING,
			);
			// SAFETY: cancelPaymentIntent is callable through DirectEndpoint.
			const cancelEndpoint = cancelPaymentIntent(
				rateLimiters,
			) as DirectEndpoint;
			// SAFETY: calling a route endpoint with asResponse: true resolves to a Response.
			const cancelResponse = (await cancelEndpoint({
				method: "POST",
				params: { id: addPrefix("payment_intents", intentId) },
				body: {},
				context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
				}),
				asResponse: true,
			})) as Response;
			// SAFETY: the cancel payment intent endpoint returns a JSON object with a status field.
			const canceled = (await cancelResponse.json()) as { status: string };
			expect(canceled.status).toBe(PaymentIntentStatus.CANCELED);

			const outcome = await callback(success(intentId, 3000)).then(
				() => "settled",
				(error: Error) => String(error.cause),
			);

			expect({
				outcome,
				intent: (await intentRow(intentId))?.status,
				captured: (await ledgerRows(intentId)) > 0,
			}).toEqual({
				outcome: "settled",
				intent: PaymentIntentStatus.SUCCEEDED,
				captured: true,
			});
		});
	},
);
