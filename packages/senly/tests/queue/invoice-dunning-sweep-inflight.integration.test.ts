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

import { stripPrefix } from "@/core/db/utils";
import { handleInvoiceDunningSweep } from "@/core/queue/workers/invoices";
import { DEFAULT_DUNNING_CONFIG } from "@/core/subscriptions/retry-policy";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const DAY_MS = 24 * 60 * 60 * 1000;

describe.skipIf(skip !== null)(
	"dunning sweep with a payment in flight (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;
		const queues = partialFake<InternalQueues>({});

		beforeAll(async () => {
			kit = await createTestDatabase();
			context = partialFake<PaymentContext>({
				options: { version: DEFAULT_VERSION },
				dunning: DEFAULT_DUNNING_CONFIG,
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			});
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		const seedOverdueInvoiceWithIntent = async (
			status: PaymentIntentStatus,
		) => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `sweep-inflight-${Date.now()}@example.com`,
				first_name: "Kamau",
				phone_number: "+254700000001",
			});
			const draft = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			await kit.internalAdapter.createInvoiceItem({
				invoice_id: draft.id,
				description: "Retainer",
				quantity: 1,
				unit_amount: 40_000,
				currency: Currency.KES,
			});
			const invoice = await kit.internalAdapter.finalizeInvoice(draft.id);
			if (!invoice) throw new Error("finalize returned nothing");
			await kit.pool.query("update invoices set due_date = $2 where id = $1", [
				stripPrefix(invoice.id),
				new Date(Date.now() - 30 * DAY_MS),
			]);
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: invoice.amount_due,
				currency: Currency.KES,
				phone_number: "+254700000001",
				customer_id: customer.id,
				provider: "DARAJA",
				invoice_id: invoice.id,
			});
			await kit.pool.query(
				"update payment_intents set status = $2 where id = $1",
				[stripPrefix(intent.id), status],
			);
			return { invoiceId: stripPrefix(invoice.id), intentId: intent.id };
		};

		const invoiceStatus = async (invoiceId: string) => {
			const { rows } = await kit.pool.query<{ status: string }>(
				"select status from invoices where id = $1",
				[invoiceId],
			);
			return rows[0]?.status;
		};

		const sweep = () =>
			handleInvoiceDunningSweep(
				context,
				kit.internalAdapter,
				queues,
				kit.adapter,
				DEFAULT_VERSION,
			);

		test.each([
			PaymentIntentStatus.PROCESSING,
			PaymentIntentStatus.REQUIRES_ACTION,
		])(
			"defers marking an overdue invoice uncollectible while its payment is %s",
			async (status) => {
				const { invoiceId } = await seedOverdueInvoiceWithIntent(status);

				const result = await sweep();

				expect(result).toMatchObject({ uncollectible: 0, deferred: 1 });
				expect(await invoiceStatus(invoiceId)).toBe(InvoiceStatus.OPEN);
			},
		);

		test("marks it uncollectible once the payment has failed", async () => {
			const { invoiceId, intentId } = await seedOverdueInvoiceWithIntent(
				PaymentIntentStatus.PROCESSING,
			);
			await sweep();
			await kit.pool.query(
				"update payment_intents set status = 'FAILED' where id = $1",
				[stripPrefix(intentId)],
			);

			const result = await sweep();

			expect(result).toMatchObject({ uncollectible: 1, deferred: 0 });
			expect(await invoiceStatus(invoiceId)).toBe(InvoiceStatus.UNCOLLECTIBLE);
		});
	},
);
