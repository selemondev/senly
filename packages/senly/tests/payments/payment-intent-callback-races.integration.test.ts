import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import {
	CollectionMethod,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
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
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { createQueues } from "@/core/queue/queues/queue.config";
import { handlePaymentCallbackDurable } from "@/core/queue/workers/payments";
import { createRuntimeEvents } from "@/core/runtime/events";
import { DEFAULT_DUNNING_CONFIG } from "@/core/subscriptions/retry-policy";
import type { PaymentContext } from "@/core/types/context";
import type {
	InternalQueues,
	PaymentCallbackJobData,
} from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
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

describe.skipIf(skip !== null)(
	"one STK payment under concurrent callbacks and API calls (real PostgreSQL)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			redis = await createTestRedis();
			queues = createQueues({
				connection: redis.connection,
				prefix: `test-pi-races-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
			context = partialFake<PaymentContext & { requestId: string }>({
				options: { version: DEFAULT_VERSION },
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: queues,
				runtimeEvents: createRuntimeEvents(),
				requestId: "pi-races",
				dunning: DEFAULT_DUNNING_CONFIG,
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
				paymentRegistry: createTestPaymentRegistry(),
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
			await kit.reset();
			await queues.payment.obliterate({ force: true });
		});

		const seedProcessingIntent = async (amount: number) => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `races-${randomUUID()}@example.com`,
				first_name: "Otieno",
				phone_number: "+254711222333",
			});
			const invoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
			});
			const invoiceId = stripPrefix(invoice.id);
			await kit.pool.query(
				`update invoices
				   set status = 'OPEN', subtotal = $1, total = $1, amount_due = $1,
				       finalized_at = now(), updated_at = now(), number = $3
				 where id = $2`,
				[amount, invoiceId, `INV-RACE-${randomUUID().slice(0, 8)}`],
			);
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount,
				currency: Currency.KES,
				phone_number: "+254711222333",
				customer_id: customer.id,
				provider: "DARAJA",
				invoice_id: invoiceId,
			});
			const intentId = stripPrefix(intent.id);
			await kit.pool.query(
				"update payment_intents set status = 'PROCESSING' where id = $1",
				[intentId],
			);
			await kit.internalAdapter.updatePaymentIntent(intentId, {
				provider_transaction_id: `ws_CO_${intentId}`,
			});
			await kit.pool.query(
				"update invoices set payment_intent_id = $2 where id = $1",
				[invoiceId, intentId],
			);
			return { intentId, invoiceId };
		};

		const callbackJob = (
			intentId: string,
			amount: number,
			resultCode: number,
			eventSuffix: string,
		): PaymentCallbackJobData => {
			const job: PaymentCallbackJobData = {
				provider: "DARAJA",
				provider_account_id: "600000",
				payment_intent_id: intentId,
				provider_transaction_id: `ws_CO_${intentId}`,
				provider_event_id: `EVT_${eventSuffix}_${intentId}`,
				provider_event_payload_hash: `hash_${eventSuffix}_${intentId}`,
				result_code: resultCode,
				result_description:
					resultCode === 0
						? "The service request is processed successfully."
						: "Request cancelled by user",
			};
			if (resultCode === 0) job.amount = amount;
			return job;
		};

		const callback = (data: PaymentCallbackJobData) =>
			handlePaymentCallbackDurable(
				data,
				context,
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
			);

		const snapshot = async (intentId: string, invoiceId: string) => {
			const intent = await kit.pool.query<{ status: string }>(
				"select status from payment_intents where id = $1",
				[intentId],
			);
			const invoice = await kit.pool.query<{
				status: string;
				amount_paid: string;
			}>("select status, amount_paid from invoices where id = $1", [invoiceId]);
			const captures = await kit.pool.query<{ groups: number }>(
				"select count(distinct entry_group_id)::int as groups from ledger_entries where source_type = 'payment_intent' and source_id = $1",
				[intentId],
			);
			const succeededEvents = await kit.pool.query<{ n: number }>(
				"select count(*)::int as n from events where type = 'payment_intent.succeeded' and object_id = $1",
				[intentId],
			);
			const refunds = await kit.pool.query<{ n: number }>(
				"select count(*)::int as n from refunds where payment_intent_id = $1",
				[intentId],
			);
			return {
				intent: intent.rows[0]?.status,
				invoice: invoice.rows[0]?.status,
				amountPaid: Number(invoice.rows[0]?.amount_paid),
				captureGroups: captures.rows[0]?.groups,
				succeededEvents: succeededEvents.rows[0]?.n,
				refunds: refunds.rows[0]?.n,
			};
		};

		const settledOnce = {
			intent: PaymentIntentStatus.SUCCEEDED,
			invoice: InvoiceStatus.PAID,
			amountPaid: 3000,
			captureGroups: 1,
			succeededEvents: 1,
			refunds: 0,
		};

		test("eight success callbacks for one STK prompt arriving together capture the payment once", async () => {
			const { intentId, invoiceId } = await seedProcessingIntent(3000);

			const outcomes = await Promise.allSettled(
				Array.from({ length: 8 }, (_, index) =>
					callback(callbackJob(intentId, 3000, 0, `dup${index}`)),
				),
			);

			expect(outcomes.filter((o) => o.status === "rejected")).toEqual([]);
			expect(await snapshot(intentId, invoiceId)).toEqual(settledOnce);
		});

		test("a success and a failure callback for one STK prompt arriving together end SUCCEEDED and captured once", async () => {
			const { intentId, invoiceId } = await seedProcessingIntent(3000);

			const outcomes = await Promise.allSettled([
				callback(callbackJob(intentId, 3000, 1032, "fail")),
				callback(callbackJob(intentId, 3000, 0, "ok")),
			]);

			expect(outcomes.filter((o) => o.status === "rejected")).toEqual([]);
			expect(await snapshot(intentId, invoiceId)).toEqual(settledOnce);
		});

		test("a merchant cancel racing the success callback of an open prompt still captures the payment once", async () => {
			const { intentId, invoiceId } = await seedProcessingIntent(3000);
			// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
			const cancelEndpoint = cancelPaymentIntent(
				rateLimiters,
			) as DirectEndpoint;
			const cancel = () =>
				cancelEndpoint({
					method: "POST",
					params: { id: addPrefix("payment_intents", intentId) },
					body: { cancellation_reason: "requested_by_customer" },
					context,
					request: new Request("https://merchant.example.com", {
						method: "POST",
					}),
					asResponse: true,
				});

			const outcomes = await Promise.allSettled([
				cancel(),
				callback(callbackJob(intentId, 3000, 0, "ok")),
			]);

			expect(outcomes[1]?.status).toBe("fulfilled");
			expect(await snapshot(intentId, invoiceId)).toEqual(settledOnce);
		});
	},
);
