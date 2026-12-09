import { randomUUID } from "node:crypto";

import {
	AuditActor,
	CollectionMethod,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
	Price,
	Product,
	SubscriptionStatus,
} from "@senly/shared";
import type { Job } from "bullmq";
import { UnrecoverableError } from "bullmq";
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
import {
	handleSubscriptionCancel,
	handleSubscriptionRenewal,
} from "@/core/queue/workers/subscriptions";
import { buildEmailContent } from "@/core/queue/workers/worker.config";
import {
	createRuntimeEvents,
	type SenlyRuntimeEvent,
} from "@/core/runtime/events";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type {
	EmailJobData,
	InternalQueues,
	SubscriptionJobData,
} from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)(
	"subscription cancel job (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let context: PaymentContext;
		const emittedEvents: SenlyRuntimeEvent[] = [];

		beforeAll(async () => {
			kit = await createTestDatabase();
			redis = await createTestRedis();
			queues = createQueues({
				connection: redis.connection,
				prefix: `test-sub-cancel-${Math.trunc(process.hrtime()[1]).toString(36)}`,
				email: true,
			});
			const runtimeEvents = createRuntimeEvents();
			runtimeEvents.subscribe((event) => {
				emittedEvents.push(event);
			});
			context = partialFake<PaymentContext>({
				options: { version: DEFAULT_VERSION },
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: queues,
				runtimeEvents,
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
					set: () => {},
					logWarning: () => {},
					flush: async () => {},
				},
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
			emittedEvents.length = 0;
		});

		const seedSubscription = async (
			collectionMethod: CollectionMethod,
		): Promise<{ id: string; status: string }> => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `cancel-job-${Date.now()}@example.com`,
				first_name: "Otieno",
				phone_number: "+254700000002",
			});
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Cancel job plan ${Date.now()}`,
					type: Product.SERVICE,
				}),
			);
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: 40_000,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			if (collectionMethod === CollectionMethod.SEND_INVOICE) {
				return kit.internalAdapter.createSubscription({
					customer_id: customer.id,
					items: [{ price_id: price.id, quantity: 1 }],
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
					cancel_at_period_end: false,
				});
			}
			const methodId = randomUUID();
			await kit.pool.query(
				"insert into payment_methods (id, customer_id, payment_provider, payer_type, payer_identifier, is_default, updated_at) values ($1, $2, 'DARAJA', 'phone', '+254700000002', true, now())",
				[methodId, stripPrefix(customer.id)],
			);
			return kit.internalAdapter.createSubscription({
				customer_id: stripPrefix(customer.id),
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
				payment_method_id: methodId,
				cancel_at_period_end: false,
			});
		};

		const runCancel = (subscriptionId: string, cancelAtPeriodEnd: boolean) =>
			handleSubscriptionCancel(
				context,
				partialFake<Job<SubscriptionJobData>>({
					id: "cancel-job-test",
					data: {
						type: "cancel",
						data: {
							subscription_id: subscriptionId,
							reason: "requested",
							cancel_at_period_end: cancelAtPeriodEnd,
						},
					},
				}),
				kit.internalAdapter,
				queues,
				kit.adapter,
				DEFAULT_VERSION,
			);

		test("fails a refused period-end cancel without retries or writes", async () => {
			const subscription = await seedSubscription(
				CollectionMethod.SEND_INVOICE,
			);
			await kit.pool.query(
				"update subscriptions set status = 'UNPAID' where id = $1",
				[stripPrefix(subscription.id)],
			);

			let failure: Error | null = null;
			try {
				await runCancel(subscription.id, true);
			} catch (error) {
				if (!(error instanceof Error)) throw error;
				failure = error;
			}

			expect(failure).toBeInstanceOf(UnrecoverableError);
			const refused = emittedEvents.find(
				(event) => event.type === "subscription.cancel_failed",
			);
			expect(refused?.data).toMatchObject({
				outcome: "failed",
				resource: { id: subscription.id },
				error: { code: "INVALID_STATUS_TRANSITION" },
			});
			const { rows } = await kit.pool.query<{
				status: string;
				cancel_at_period_end: boolean;
				canceled_at: Date | null;
			}>(
				"select status, cancel_at_period_end, canceled_at from subscriptions where id = $1",
				[stripPrefix(subscription.id)],
			);
			expect(rows[0]).toEqual({
				status: SubscriptionStatus.UNPAID,
				cancel_at_period_end: false,
				canceled_at: null,
			});
			const { rows: events } = await kit.pool.query(
				"select 1 from events where type = 'subscription.canceled' and object_id = $1",
				[stripPrefix(subscription.id)],
			);
			expect(events).toEqual([]);
			const emailJobs = await queues.email?.getJobCounts();
			expect(Object.values(emailJobs ?? {}).every((n) => n === 0)).toBe(true);
		});

		test("cancel now of an incomplete subscription voids its invoice and payment intent", async () => {
			const subscription = await seedSubscription(
				CollectionMethod.CHARGE_AUTOMATICALLY,
			);
			expect(subscription.status).toBe(SubscriptionStatus.INCOMPLETE);

			await runCancel(subscription.id, false);

			const key = stripPrefix(subscription.id);
			const { rows: invoices } = await kit.pool.query<{
				id: string;
				status: string;
			}>("select id, status from invoices where subscription_id = $1", [key]);
			expect(invoices.map((invoice) => invoice.status)).toEqual([
				InvoiceStatus.VOID,
			]);
			const { rows: intents } = await kit.pool.query<{
				id: string;
				status: string;
			}>("select id, status from payment_intents where subscription_id = $1", [
				key,
			]);
			expect(intents.map((intent) => intent.status)).toEqual([
				PaymentIntentStatus.CANCELED,
			]);
			const { rows: audits } = await kit.pool.query<{
				object_type: string;
				actor_type: string;
				metadata: { request_id?: string };
			}>(
				"select object_type, actor_type, metadata from audit_logs where object_id = any($1) order by object_type",
				[[invoices[0]?.id, intents[0]?.id]],
			);
			expect(audits).toEqual([
				{
					object_type: "invoice",
					actor_type: AuditActor.SYSTEM,
					metadata: { request_id: "job:cancel-job-test" },
				},
				{
					object_type: "payment_intent",
					actor_type: AuditActor.SYSTEM,
					metadata: { request_id: "job:cancel-job-test" },
				},
			]);
		});

		const emailsFor = async (subscriptionId: string) =>
			((await queues.email?.getJobs(["waiting", "delayed"])) ?? []).flatMap(
				(job) => {
					// SAFETY: the email queue only carries jobs built by `enqueueEmail` from `EmailJobData`.
					const email = job.data as EmailJobData;
					return "subscription_id" in email.data &&
						email.data.subscription_id === subscriptionId
						? [email]
						: [];
				},
			);

		test("a period-end cancel emails the end date and sends no canceled email", async () => {
			const subscription = await seedSubscription(
				CollectionMethod.SEND_INVOICE,
			);
			expect(subscription.status).toBe(SubscriptionStatus.ACTIVE);
			await kit.pool.query(
				"update subscriptions set current_period_end = $2 where id = $1",
				[stripPrefix(subscription.id), new Date("2030-02-01T00:00:00Z")],
			);

			await runCancel(subscription.id, true);

			const emails = await emailsFor(subscription.id);
			expect(emails.map((email) => email.type)).toEqual([
				"subscription.cancel_scheduled",
			]);
			const [scheduled] = emails;
			if (!scheduled) throw new Error("no scheduled-cancel email was queued");
			expect(scheduled.data).toMatchObject({
				cancel_at: Date.parse("2030-02-01T00:00:00Z") / 1000,
				reason: "requested",
			});
			const content = buildEmailContent(
				scheduled.type,
				scheduled.data,
				"Africa/Nairobi",
			);
			expect(content.subject).toBe("Subscription ends on 1 February 2030");
			expect(content.text).toBe(
				"The subscription ends on 1 February 2030. Reason: requested",
			);
		});

		test("a cancel now sends the canceled email", async () => {
			const subscription = await seedSubscription(
				CollectionMethod.SEND_INVOICE,
			);

			await runCancel(subscription.id, false);

			expect(
				(await emailsFor(subscription.id)).map((email) => email.type),
			).toEqual(["subscription.canceled"]);
		});

		test("the period end of a scheduled cancel sends one canceled email, also when the renewal job runs again", async () => {
			const subscription = await seedSubscription(
				CollectionMethod.SEND_INVOICE,
			);
			const periodEnd = new Date(
				Math.floor((Date.now() - 24 * 60 * 60 * 1000) / 1000) * 1000,
			);
			await kit.pool.query(
				"update subscriptions set current_period_start = $2::timestamptz - interval '30 days', current_period_end = $2 where id = $1",
				[stripPrefix(subscription.id), periodEnd],
			);
			await runCancel(subscription.id, true);

			for (const attempt of [1, 2]) {
				await handleSubscriptionRenewal(
					context,
					// SAFETY: the handler reads only `id` and `data` from the job.
					{
						id: `renewal-scheduled-cancel-${attempt}`,
						data: {
							type: "renewal",
							data: {
								subscription_id: subscription.id,
								period_end: periodEnd.toISOString(),
							},
						},
					} as Job<SubscriptionJobData>,
					kit.internalAdapter,
					queues,
					kit.adapter,
					DEFAULT_VERSION,
				);
			}

			const { rows } = await kit.pool.query<{ status: string }>(
				"select status from subscriptions where id = $1",
				[stripPrefix(subscription.id)],
			);
			expect(rows[0]?.status).toBe(SubscriptionStatus.CANCELED);
			expect(
				(await emailsFor(subscription.id))
					.map((email) => email.type)
					.toSorted(),
			).toEqual(["subscription.cancel_scheduled", "subscription.canceled"]);
		});

		test("an UNPAID subscription with a scheduled cancel ends CANCELED at the period end with no new invoice", async () => {
			const subscription = await seedSubscription(
				CollectionMethod.SEND_INVOICE,
			);
			const periodEnd = new Date(
				Math.floor((Date.now() - 24 * 60 * 60 * 1000) / 1000) * 1000,
			);
			await kit.pool.query(
				"update subscriptions set current_period_start = $2::timestamptz - interval '30 days', current_period_end = $2 where id = $1",
				[stripPrefix(subscription.id), periodEnd],
			);
			await runCancel(subscription.id, true);
			await kit.pool.query(
				"update subscriptions set status = 'UNPAID' where id = $1",
				[stripPrefix(subscription.id)],
			);
			const invoicesBefore = await kit.pool.query(
				"select id from invoices where subscription_id = $1",
				[stripPrefix(subscription.id)],
			);

			await handleSubscriptionRenewal(
				context,
				// SAFETY: the handler reads only `id` and `data` from the job.
				{
					id: "renewal-unpaid-scheduled-cancel",
					data: {
						type: "renewal",
						data: {
							subscription_id: subscription.id,
							period_end: periodEnd.toISOString(),
						},
					},
				} as Job<SubscriptionJobData>,
				kit.internalAdapter,
				queues,
				kit.adapter,
				DEFAULT_VERSION,
			);

			const { rows } = await kit.pool.query<{
				status: string;
				ended_at: Date | null;
			}>("select status, ended_at from subscriptions where id = $1", [
				stripPrefix(subscription.id),
			]);
			expect(rows[0]).toEqual({
				status: SubscriptionStatus.CANCELED,
				ended_at: periodEnd,
			});
			const invoicesAfter = await kit.pool.query(
				"select id from invoices where subscription_id = $1",
				[stripPrefix(subscription.id)],
			);
			expect(invoicesAfter.rows).toHaveLength(invoicesBefore.rows.length);
		});
	},
);
