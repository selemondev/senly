import {
	CollectionMethod,
	Currency,
	PaymentIntentStatus,
	Price,
	Product,
	SubscriptionStatus,
} from "@senly/shared";
import { DelayedError, type Job } from "bullmq";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
	setDefaultTimeout,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { createQueues } from "@/core/queue/queues/queue.config";
import { handleInvoiceAutoCharge } from "@/core/queue/workers/invoices";
import { handlePaymentCallbackDurable } from "@/core/queue/workers/payments";
import { handleSubscriptionDunning } from "@/core/queue/workers/subscriptions";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import {
	DEFAULT_DUNNING_CONFIG,
	MAX_DUNNING_PROMPTS_PER_DAY,
	maxDunningAttempts,
} from "@/core/subscriptions/retry-policy";
import { zonedParts } from "@/core/subscriptions/zoned-time";
import type { PaymentContext } from "@/core/types/context";
import type {
	InternalQueues,
	InvoiceJobData,
	SubscriptionJobData,
} from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";
import {
	seedStkPrompt,
	seedStkRound,
} from "@/test-support/stk-prompt-attempts";

const skip = integrationUnavailableReason();
const AMOUNT = 40_000;
const ZONE = "Africa/Nairobi";
const FIRST_FAILURE = new Date("2030-03-02T05:00:00.000Z");
const PROVIDER_FAILURE_RESULT_CODE = 1001;
const EPISODE_DAYS = 16;

const localDay = (at: Date): string => {
	const parts = zonedParts(at, ZONE);
	return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
};

type SeededInvoice = {
	customer: { id: string };
	subscriptionId: string;
	invoiceId: string;
};

const perDay = (instants: Date[]) => {
	const counts: Record<string, number> = {};
	for (const at of instants) {
		const day = localDay(at);
		counts[day] = (counts[day] ?? 0) + 1;
	}
	return counts;
};

describe.skipIf(skip !== null)(
	"provider-class dunning retries over a full episode (real PostgreSQL + Redis)",
	() => {
		setDefaultTimeout(120_000);
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			redis = await createTestRedis();
			queues = createQueues({
				connection: redis.connection,
				email: true,
				prefix: `test-prompt-cap-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
			// SAFETY: the handlers under test read only these context fields.
			context = {
				options: { version: DEFAULT_VERSION },
				dunning: DEFAULT_DUNNING_CONFIG,
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: queues,
				paymentRegistry: createTestPaymentRegistry(),
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				logger: {
					debug: () => {},
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			} as unknown as PaymentContext;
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
			vi.useFakeTimers({ toFake: ["Date"] });
			vi.setSystemTime(FIRST_FAILURE);
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		const seedPastDueInvoice = async (): Promise<SeededInvoice> => {
			const customer = await kit.internalAdapter.createCustomer({
				email: "prompt-cap@example.com",
				first_name: "Akinyi",
				phone_number: "+254700000321",
			});
			await kit.internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				payer: { type: "phone", value: "+254700000321" },
				provider: "DARAJA",
			});
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: "Prompt cap plan",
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
				   set status = 'ACTIVE', collection_method = 'CHARGE_AUTOMATICALLY', days_until_due = null
				 where id = $1`,
				[subscriptionId],
			);
			const { rows } = await kit.pool.query<{ id: string }>(
				"select id from invoices where subscription_id = $1",
				[subscriptionId],
			);
			const invoiceId = rows[0]!.id;
			await kit.pool.query(
				`update invoices
				   set status = 'OPEN', collection_method = 'CHARGE_AUTOMATICALLY',
				       subtotal = $2, total = $2, amount_due = $2,
				       finalized_at = now(), updated_at = now(),
				       number = 'T-' || right(replace(id::text, '-', ''), 16)
				 where id = $1`,
				[invoiceId, AMOUNT],
			);
			return { customer, subscriptionId, invoiceId };
		};

		const failProviderSide = async (intentId: string) => {
			const attempts =
				await kit.internalAdapter.listPaymentAttemptsForIntent(intentId);
			const attempt = attempts.at(-1);
			const refKey = attempt ? stripPrefix(attempt.id) : intentId;
			const checkoutRequestId =
				attempt?.provider_reference ?? `ws_CO_${refKey}`;
			if (!attempt?.provider_reference) {
				await kit.internalAdapter.updatePaymentIntent(intentId, {
					provider_transaction_id: checkoutRequestId,
				});
			}
			await handlePaymentCallbackDurable(
				{
					provider: "DARAJA",
					provider_account_id: "600000",
					payment_intent_id: intentId,
					provider_transaction_id: checkoutRequestId,
					provider_event_id: `EVT_${refKey}`,
					provider_event_payload_hash: `hash_${refKey}`,
					result_code: PROVIDER_FAILURE_RESULT_CODE,
					result_description: "The transaction is being processed",
					amount: AMOUNT,
				},
				context,
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
			);
		};

		const seedFirstPrompt = async (seeded: SeededInvoice) => {
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: AMOUNT,
				currency: Currency.KES,
				phone_number: "+254700000321",
				customer_id: seeded.customer.id,
				provider: "DARAJA",
				invoice_id: seeded.invoiceId,
				subscription_id: seeded.subscriptionId,
			});
			const intentId = stripPrefix(intent.id);
			await seedStkPrompt(kit, intentId, `ws_CO_${intentId}`, {
				key: await seedStkRound(kit, intentId),
			});
			await kit.pool.query(
				"update payment_intents set status = $2 where id = $1",
				[intentId, PaymentIntentStatus.PROCESSING],
			);
			await kit.pool.query(
				"update invoices set payment_intent_id = $2 where id = $1",
				[seeded.invoiceId, intentId],
			);
			return intentId;
		};

		const runDunning = (
			subscriptionId: string,
			invoiceId: string,
			attempt: number,
		) =>
			handleSubscriptionDunning(
				context,
				// SAFETY: the dunning handler reads only the job id and data.
				{
					id: `prompt-cap-${attempt}`,
					moveToDelayed: async () => {},
					data: {
						type: "dunning",
						data: {
							subscription_id: subscriptionId,
							invoice_id: invoiceId,
							attempt,
							max_attempts: maxDunningAttempts(DEFAULT_DUNNING_CONFIG),
						},
					},
				} as unknown as Job<SubscriptionJobData>,
				kit.internalAdapter,
				queues,
				kit.adapter,
				DEFAULT_VERSION,
			);

		const runQueuedAutoCharges = async (invoiceId: string) => {
			for (const job of await queues.invoice.getJobs(["waiting", "delayed"])) {
				if (
					job.data.type !== "auto_charge" ||
					stripPrefix(job.data.data.invoice_id) !== invoiceId
				) {
					continue;
				}
				await handleInvoiceAutoCharge(
					context,
					// SAFETY: the job was filtered to type "auto_charge" above.
					job as Job<InvoiceJobData>,
					kit.internalAdapter,
					queues,
					kit.adapter,
				);
				await job.remove();
			}
		};

		const invoiceRow = async (invoiceId: string) => {
			const { rows } = await kit.pool.query<{
				attempt_count: number;
				next_payment_attempt: Date | null;
				payment_intent_id: string | null;
			}>(
				"select attempt_count, next_payment_attempt, payment_intent_id from invoices where id = $1",
				[invoiceId],
			);
			return rows[0]!;
		};

		const subscriptionStatus = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<{ status: string }>(
				"select status from subscriptions where id = $1",
				[subscriptionId],
			);
			return rows[0]?.status;
		};

		const seedFinishedIntents = async (
			seeded: SeededInvoice,
			count: number,
			delivered: boolean,
		) => {
			for (let index = 0; index < count; index++) {
				const intent = await kit.internalAdapter.createPaymentIntent({
					amount: AMOUNT,
					currency: Currency.KES,
					phone_number: "+254700000321",
					customer_id: seeded.customer.id,
					provider: "DARAJA",
					invoice_id: seeded.invoiceId,
					subscription_id: seeded.subscriptionId,
				});
				const intentId = stripPrefix(intent.id);
				const key = await seedStkRound(kit, intentId);
				if (delivered) {
					await seedStkPrompt(kit, intentId, `ws_CO_${intentId}`, { key });
				}
				await kit.pool.query(
					"update payment_intents set status = $2 where id = $1",
					[intentId, PaymentIntentStatus.FAILED],
				);
			}
		};

		const autoChargeJobCount = async (invoiceId: string) =>
			(
				await queues.invoice.getJobs(["waiting", "delayed", "prioritized"])
			).filter(
				(job) =>
					job.data.type === "auto_charge" &&
					stripPrefix(job.data.data.invoice_id) === invoiceId,
			).length;

		const markPastDue = async (seeded: SeededInvoice) => {
			await kit.pool.query(
				"update subscriptions set status = 'PAST_DUE' where id = $1",
				[seeded.subscriptionId],
			);
			await kit.pool.query(
				"update invoices set attempt_count = 1, dunning_started_at = $2, next_payment_attempt = $2 where id = $1",
				[seeded.invoiceId, FIRST_FAILURE],
			);
		};

		test("a 16-day episode of provider-side failures sends at most 3 prompts, events and emails per local day", async () => {
			const seeded = await seedPastDueInvoice();
			await failProviderSide(await seedFirstPrompt(seeded));

			for (let step = 0; step < 400; step++) {
				const invoice = await invoiceRow(seeded.invoiceId);
				if (!invoice.next_payment_attempt) break;
				if (invoice.next_payment_attempt.getTime() > Date.now()) {
					vi.setSystemTime(invoice.next_payment_attempt);
				}
				await Promise.all([
					queues.subscription.obliterate({ force: true }),
					queues.invoice.obliterate({ force: true }),
				]);
				const attempt = Math.min(
					invoice.attempt_count + 1,
					maxDunningAttempts(DEFAULT_DUNNING_CONFIG) + 1,
				);
				await runDunning(seeded.subscriptionId, seeded.invoiceId, attempt);
				if (
					(await subscriptionStatus(seeded.subscriptionId)) !==
					SubscriptionStatus.PAST_DUE
				) {
					break;
				}
				await runQueuedAutoCharges(seeded.invoiceId);
				const after = await invoiceRow(seeded.invoiceId);
				if (after.payment_intent_id) {
					await failProviderSide(stripPrefix(after.payment_intent_id));
				}
			}

			expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
				SubscriptionStatus.UNPAID,
			);

			const { rows: intents } = await kit.pool.query<{
				id: string;
				status: string;
			}>(
				"select id, status from payment_intents where invoice_id = $1 order by created_at",
				[seeded.invoiceId],
			);
			const { rows: attempts } = await kit.pool.query<{ created_at: Date }>(
				`select pa.created_at
				   from payment_attempts pa
				   join payment_intents pi on pi.id = pa.payment_intent_id
				  where pi.invoice_id = $1
				  order by pa.created_at`,
				[seeded.invoiceId],
			);
			const { rows: events } = await kit.pool.query<{ created_at: Date }>(
				"select created_at from events where object_id = $1 and type = 'invoice.payment_failed' order by created_at",
				[seeded.invoiceId],
			);
			const emails = (
				(await queues.email?.getJobs(["waiting", "delayed", "prioritized"])) ??
				[]
			).filter((job) => job.data.type === "invoice.payment_failed");

			const expectedPerDay = Object.fromEntries(
				Array.from({ length: EPISODE_DAYS }, (_, index) => [
					localDay(new Date(FIRST_FAILURE.getTime() + index * 86_400_000)),
					MAX_DUNNING_PROMPTS_PER_DAY,
				]),
			);
			expect(intents).toHaveLength(1);
			expect(intents[0]?.status).toBe(PaymentIntentStatus.FAILED);
			expect(perDay(attempts.map((row) => row.created_at))).toEqual(
				expectedPerDay,
			);
			expect(perDay(events.map((row) => row.created_at))).toEqual(
				expectedPerDay,
			);
			expect(attempts).toHaveLength(EPISODE_DAYS * MAX_DUNNING_PROMPTS_PER_DAY);
			expect(events).toHaveLength(EPISODE_DAYS * MAX_DUNNING_PROMPTS_PER_DAY);
			expect(emails).toHaveLength(EPISODE_DAYS * MAX_DUNNING_PROMPTS_PER_DAY);
		});

		test("a dunning retry is deferred to the next day's first prompt hour once manual and automatic prompts used up the day", async () => {
			const seeded = await seedPastDueInvoice();
			await markPastDue(seeded);
			await seedFinishedIntents(seeded, MAX_DUNNING_PROMPTS_PER_DAY, true);

			await expect(
				runDunning(seeded.subscriptionId, seeded.invoiceId, 2),
			).rejects.toBeInstanceOf(DelayedError);

			expect(await autoChargeJobCount(seeded.invoiceId)).toBe(0);
			const invoice = await invoiceRow(seeded.invoiceId);
			expect(invoice.attempt_count).toBe(1);
			expect(invoice.next_payment_attempt?.toISOString()).toMatch(
				/^2030-03-03T05:/,
			);
		});

		test("a dunning retry still prompts while the day has one prompt left", async () => {
			const seeded = await seedPastDueInvoice();
			await markPastDue(seeded);
			await seedFinishedIntents(seeded, MAX_DUNNING_PROMPTS_PER_DAY - 1, true);

			await runDunning(seeded.subscriptionId, seeded.invoiceId, 2);

			expect(await autoChargeJobCount(seeded.invoiceId)).toBe(1);
		});

		test("prompts that failed at enqueue with no provider reference do not use up the day", async () => {
			const seeded = await seedPastDueInvoice();
			await markPastDue(seeded);
			await seedFinishedIntents(seeded, MAX_DUNNING_PROMPTS_PER_DAY, false);

			await runDunning(seeded.subscriptionId, seeded.invoiceId, 2);

			expect(await autoChargeJobCount(seeded.invoiceId)).toBe(1);
		});
	},
);
