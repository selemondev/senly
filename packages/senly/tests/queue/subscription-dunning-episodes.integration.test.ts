import {
	CollectionMethod,
	Currency,
	PaymentIntentStatus,
	Price,
	Product,
	SubscriptionStatus,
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
import { createQueues } from "@/core/queue/queues/queue.config";
import { handlePaymentCallbackDurable } from "@/core/queue/workers/payments";
import { enqueueDueSubscriptionDunning } from "@/core/queue/workers/subscriptions";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import { DEFAULT_DUNNING_CONFIG } from "@/core/subscriptions/retry-policy";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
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
const AMOUNT = 40_000;

describe.skipIf(skip !== null)(
	"repeated past-due episodes on one subscription (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			redis = await createTestRedis();
			queues = createQueues({
				connection: redis.connection,
				prefix: `test-episodes-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
			context = partialFake<PaymentContext>({
				options: { version: DEFAULT_VERSION },
				dunning: DEFAULT_DUNNING_CONFIG,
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
			await Promise.all(
				Object.values(queues).map((queue) => queue.obliterate({ force: true })),
			);
		});

		const seedActiveSubscription = async (
			tag = "a",
			phone = "+254700000123",
		) => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `episodes-${tag}@example.com`,
				first_name: "Otieno",
				phone_number: phone,
			});
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Episodes plan ${tag}`,
					type: Product.SERVICE,
				}),
			);
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: AMOUNT,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
			const subscriptionId = stripPrefix(subscription.id);
			await kit.pool.query(
				`update subscriptions
				   set status = 'ACTIVE', collection_method = 'SEND_INVOICE', days_until_due = null
				 where id = $1`,
				[subscriptionId],
			);
			await kit.pool.query(
				"update invoices set status = 'VOID' where subscription_id = $1",
				[subscriptionId],
			);
			return { customer, subscriptionId };
		};

		const openInvoice = async (customerId: string, subscriptionId: string) => {
			const invoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customerId,
				collection_method: CollectionMethod.SEND_INVOICE,
			});
			const invoiceId = stripPrefix(invoice.id);
			await kit.pool.query(
				`update invoices
				   set status = 'OPEN', subscription_id = $2, subtotal = $3, total = $3,
				       amount_due = $3, finalized_at = now(),
				       number = 'T-' || right(replace(id::text, '-', ''), 16)
				 where id = $1`,
				[invoiceId, subscriptionId, AMOUNT],
			);
			return invoiceId;
		};

		const charge = async (
			customerId: string,
			subscriptionId: string,
			invoiceId: string,
			resultCode: number,
		) => {
			const existing = (
				await kit.internalAdapter.findPaymentIntentsByInvoice(invoiceId)
			).find(
				(candidate) =>
					candidate.status === PaymentIntentStatus.REQUIRES_CONFIRMATION,
			);
			const intent =
				existing ??
				(await kit.internalAdapter.createPaymentIntent({
					amount: AMOUNT,
					currency: Currency.KES,
					phone_number: "+254700000123",
					customer_id: customerId,
					provider: "DARAJA",
					invoice_id: invoiceId,
					subscription_id: subscriptionId,
				}));
			const intentId = stripPrefix(intent.id);
			await kit.pool.query(
				"update payment_intents set status = $2 where id = $1",
				[intentId, PaymentIntentStatus.PROCESSING],
			);
			await kit.pool.query(
				"update invoices set payment_intent_id = $2 where id = $1",
				[invoiceId, intentId],
			);
			const eventTag = `${intentId}_${resultCode}_${Date.now()}`;
			await handlePaymentCallbackDurable(
				{
					provider: "DARAJA",
					provider_account_id: "600000",
					payment_intent_id: intentId,
					provider_transaction_id: `ws_CO_${eventTag}`,
					provider_event_id: `EVT_${eventTag}`,
					provider_event_payload_hash: `hash_${eventTag}`,
					result_code: resultCode,
					result_description: resultCode === 0 ? "Success" : "Cancelled",
					amount: AMOUNT,
				},
				context,
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
			);
		};

		const subscriptionStatus = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<{ status: string }>(
				"select status from subscriptions where id = $1",
				[subscriptionId],
			);
			return rows[0]?.status;
		};

		test("a second past-due episode schedules its own retry while the first episode's retry is still pending", async () => {
			const { customer, subscriptionId } = await seedActiveSubscription();
			const first = await openInvoice(customer.id, subscriptionId);
			await charge(customer.id, subscriptionId, first, 1032);
			expect(await subscriptionStatus(subscriptionId)).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			await charge(customer.id, subscriptionId, first, 0);
			expect(await subscriptionStatus(subscriptionId)).toBe(
				SubscriptionStatus.ACTIVE,
			);

			const second = await openInvoice(customer.id, subscriptionId);
			await charge(customer.id, subscriptionId, second, 1032);
			expect(await subscriptionStatus(subscriptionId)).toBe(
				SubscriptionStatus.PAST_DUE,
			);

			const scheduled = (await queues.subscription.getJobs(["delayed"]))
				.filter((job) => job.data.type === "dunning")
				.map((job) =>
					job.data.type === "dunning"
						? `${stripPrefix(job.data.data.invoice_id)}:${job.data.data.attempt}`
						: "",
				);
			expect(scheduled).toContain(`${second}:2`);
		});

		test("a finished retry policy and a future retry leave the last recovery slot for an invoice due now", async () => {
			const seeded = [
				await seedActiveSubscription("one"),
				await seedActiveSubscription("two", "+254700000124"),
				await seedActiveSubscription("three", "+254700000125"),
			].sort((a, b) => a.subscriptionId.localeCompare(b.subscriptionId));
			const ids = seeded.map((row) => row.subscriptionId);
			const invoices = [];
			for (const row of seeded) {
				invoices.push(await openInvoice(row.customer.id, row.subscriptionId));
			}
			await kit.pool.query(
				"update subscriptions set status = 'PAST_DUE' where id = any($1)",
				[ids],
			);
			await kit.pool.query(
				"update subscriptions set dunning = $2 where id = $1",
				[ids[0], { retryDelaysDays: [1], endAction: "PAST_DUE" }],
			);
			await kit.pool.query(
				"update invoices set attempt_count = 1 where id = $1",
				[invoices[0]],
			);
			await kit.pool.query(
				"update invoices set next_payment_attempt = now() + interval '1 day' where id = $1",
				[invoices[1]],
			);

			const due = await enqueueDueSubscriptionDunning(
				kit.internalAdapter,
				queues,
				1,
			);
			expect(due.due).toBe(1);
			const jobs = await queues.subscription.getJobs(["waiting", "delayed"]);
			const retries = jobs.flatMap(({ data }) =>
				data.type === "dunning" ? [stripPrefix(data.data.invoice_id)] : [],
			);
			expect(retries).toEqual([invoices[2]]);

			const all = await kit.internalAdapter.findSubscriptionsDueForDunning(3);
			expect(all.map((row) => stripPrefix(row.invoice_id))).toEqual([
				invoices[2],
				invoices[1],
			]);
		});

		test("the recovery scan reaches a PAST_DUE subscription behind a hundred with nothing left to collect", async () => {
			const template = await seedActiveSubscription("template");
			await kit.pool.query(
				`insert into subscriptions
				 select (jsonb_populate_record(null::subscriptions, to_jsonb(s) || jsonb_build_object('id', gen_random_uuid(), 'status', 'PAST_DUE'))).*
				   from subscriptions s, generate_series(1, 120)
				  where s.id = $1`,
				[template.subscriptionId],
			);
			const target = await seedActiveSubscription("target", "+254700000124");
			const invoiceId = await openInvoice(
				target.customer.id,
				target.subscriptionId,
			);
			await kit.pool.query(
				"update subscriptions set status = 'PAST_DUE' where id = $1",
				[target.subscriptionId],
			);

			const result = await enqueueDueSubscriptionDunning(
				kit.internalAdapter,
				queues,
				100,
			);

			expect(result.due).toBe(1);
			const scheduled = (
				await queues.subscription.getJobs(["waiting", "delayed"])
			).map((job) =>
				job.data.type === "dunning"
					? stripPrefix(job.data.data.invoice_id)
					: "",
			);
			expect(scheduled).toEqual([invoiceId]);
		});
	},
);
