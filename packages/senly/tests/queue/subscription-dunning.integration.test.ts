import {
	BenefitGrantStatus,
	BenefitType,
	CollectionMethod,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
	Price,
	Product,
	SubscriptionStatus,
} from "@senly/shared";
import type { Job } from "bullmq";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { payInvoice } from "@/core/api/routes/invoices/index";
import { initiatePaymentByToken } from "@/core/api/routes/pay";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { enqueueInvoiceAutoCharge } from "@/core/queue/queues/jobs";
import { createQueues } from "@/core/queue/queues/queue.config";
import { handleInvoiceAutoCharge } from "@/core/queue/workers/invoices";
import { handlePaymentCallbackDurable } from "@/core/queue/workers/payments";
import {
	enqueueDueSubscriptionDunning,
	handleSubscriptionDunning,
} from "@/core/queue/workers/subscriptions";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import { resolveDunningConfig } from "@/core/subscriptions/retry-policy";
import type { PaymentContext } from "@/core/types/context";
import type {
	InternalQueues,
	InvoiceJobData,
	SubscriptionJobData,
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
import type { JsonObject } from "@/test-support/test-clock-harness";

type DunningRouteEndpoint =
	| ReturnType<typeof payInvoice>
	| ReturnType<typeof initiatePaymentByToken>;

const skip = integrationUnavailableReason();
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_ATTEMPTS = 4;
const AMOUNT = 40_000;

describe.skipIf(skip !== null)(
	"subscription dunning after a failed charge (real PostgreSQL + Redis)",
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
				prefix: `test-dunning-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
			context = partialFake<PaymentContext>({
				options: { version: DEFAULT_VERSION },
				dunning: resolveDunningConfig({
					retryHours: { start: 0, end: 24 },
					spreadMinutes: 0,
				}),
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
					info: () => {},
					warn: () => {},
					error: () => {},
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
			await Promise.all(
				Object.values(queues).map((queue) => queue.obliterate({ force: true })),
			);
		});

		let seq = 0;
		const seedSubscription = async (status: SubscriptionStatus) => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `dunning-${Date.now()}-${seq}@example.com`,
				first_name: "Akinyi",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			await kit.internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				payer: { type: "phone", value: `+2547${String(seq).padStart(8, "0")}` },
				provider: "DARAJA",
			});
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Dunning plan ${Date.now()}-${seq}`,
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
			const benefit = await kit.internalAdapter.createBenefit({
				type: BenefitType.CUSTOM,
				name: `Dunning benefit ${Date.now()}-${seq}`,
				slug: `dunning-benefit-${Date.now()}-${seq}`,
				properties: {},
			});
			await kit.internalAdapter.attachProductBenefit(product.id, benefit.id);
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
				   set status = $2, collection_method = 'CHARGE_AUTOMATICALLY', days_until_due = null
				 where id = $1`,
				[subscriptionId, status],
			);
			const { rows } = await kit.pool.query<{ id: string }>(
				"select id from invoices where subscription_id = $1",
				[subscriptionId],
			);
			const invoiceId = rows[0]?.id;
			if (!invoiceId) throw new Error("the subscription has no invoice");
			await kit.pool.query(
				`update invoices
				   set status = 'OPEN', collection_method = 'CHARGE_AUTOMATICALLY',
				       subtotal = $2, total = $2, amount_due = $2,
				       finalized_at = now(), updated_at = now(),
				       number = 'T-' || right(replace(id::text, '-', ''), 16)
				 where id = $1`,
				[invoiceId, AMOUNT],
			);
			const grant = await kit.internalAdapter.createBenefitGrant({
				benefit_id: benefit.id,
				customer_id: customer.id,
				subscription_id: subscription.id,
				properties: {},
			});
			await kit.internalAdapter.updateBenefitGrantStatusIfCurrent(
				grant.id,
				[BenefitGrantStatus.PENDING],
				{ status: BenefitGrantStatus.GRANTED, granted_at: new Date() },
			);
			return {
				customer,
				subscriptionId,
				invoiceId,
				grantId: stripPrefix(grant.id),
			};
		};

		const seedProcessingIntent = async (
			customer: { id: string; phone_number?: string | null },
			subscriptionId: string,
			invoiceId: string,
		) => {
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: AMOUNT,
				currency: Currency.KES,
				phone_number: customer.phone_number ?? "+254700000000",
				customer_id: customer.id,
				provider: "DARAJA",
				invoice_id: invoiceId,
				subscription_id: subscriptionId,
			});
			await kit.pool.query(
				"update payment_intents set status = $2 where id = $1",
				[stripPrefix(intent.id), PaymentIntentStatus.PROCESSING],
			);
			await kit.pool.query(
				"update invoices set payment_intent_id = $2 where id = $1",
				[invoiceId, stripPrefix(intent.id)],
			);
			return stripPrefix(intent.id);
		};

		const callback = async (intentId: string, resultCode: number) => {
			const attempts =
				await kit.internalAdapter.listPaymentAttemptsForIntent(intentId);
			const latest = attempts.at(-1);
			const key = latest ? stripPrefix(latest.id) : intentId;
			const checkoutRequestId = latest?.provider_reference ?? `ws_CO_${key}`;
			return handlePaymentCallbackDurable(
				{
					provider: "DARAJA",
					provider_account_id: "600000",
					payment_intent_id: intentId,
					provider_transaction_id: checkoutRequestId,
					provider_event_id: `EVT_${key}`,
					provider_event_payload_hash: `hash_${key}`,
					result_code: resultCode,
					result_description:
						resultCode === 0 ? "Success" : "Request cancelled",
					amount: AMOUNT,
				},
				context,
				kit.internalAdapter,
				kit.adapter,
				DEFAULT_VERSION,
			);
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
					id: `dunning-test-${attempt}`,
					data: {
						type: "dunning",
						data: {
							subscription_id: subscriptionId,
							invoice_id: invoiceId,
							attempt,
							max_attempts: MAX_ATTEMPTS,
						},
					},
				} as Job<SubscriptionJobData>,
				kit.internalAdapter,
				queues,
				kit.adapter,
				DEFAULT_VERSION,
			);

		const subscriptionStatus = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<{ status: string }>(
				"select status from subscriptions where id = $1",
				[subscriptionId],
			);
			return rows[0]?.status;
		};

		const grantStatus = async (grantId: string) => {
			const { rows } = await kit.pool.query<{ status: string }>(
				"select status from benefit_grants where id = $1",
				[grantId],
			);
			return rows[0]?.status;
		};

		const invoiceAttempt = async (invoiceId: string) => {
			const { rows } = await kit.pool.query<{
				attempt_count: number;
				next_payment_attempt: Date | null;
			}>(
				"select attempt_count, next_payment_attempt from invoices where id = $1",
				[invoiceId],
			);
			return rows[0];
		};

		const eventTypes = async (objectId: string) => {
			const { rows } = await kit.pool.query<{ type: string }>(
				"select type from events where object_id = $1 order by created_at",
				[objectId],
			);
			return rows.map((row) => row.type);
		};

		const dunningJobs = async () =>
			(await queues.subscription.getJobs(["waiting", "delayed"]))
				.filter((job) => job.data.type === "dunning")
				.map((job) => ({
					attempt:
						job.data.type === "dunning" ? job.data.data.attempt : undefined,
					delay: job.opts.delay ?? 0,
				}));

		const autoChargeJobs = async (invoiceId: string) =>
			(
				await queues.invoice.getJobs([
					"waiting",
					"delayed",
					"prioritized",
					"completed",
				])
			).filter(
				(job) =>
					job.data.type === "auto_charge" &&
					stripPrefix(job.data.data.invoice_id) === invoiceId,
			);

		const expectDelay = (delay: number, days: number) => {
			expect(delay).toBeGreaterThan(days * DAY_MS - 60_000);
			expect(delay).toBeLessThanOrEqual(days * DAY_MS);
		};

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
					// SAFETY: every job fetched from queues.invoice has InvoiceJobData payload.
					job as Job<InvoiceJobData>,
					kit.internalAdapter,
					queues,
					kit.adapter,
				);
				await job.remove();
			}
		};

		const linkedIntent = async (invoiceId: string) => {
			const { rows } = await kit.pool.query<{ id: string; status: string }>(
				"select p.id, p.status from invoices i join payment_intents p on p.id = i.payment_intent_id where i.id = $1",
				[invoiceId],
			);
			return rows[0];
		};

		test.each([SubscriptionStatus.ACTIVE, SubscriptionStatus.TRIALING])(
			"a failed charge moves a %s subscription to PAST_DUE and schedules the first retry a day later",
			async (status) => {
				const seeded = await seedSubscription(status);
				const intentId = await seedProcessingIntent(
					seeded.customer,
					seeded.subscriptionId,
					seeded.invoiceId,
				);

				await callback(intentId, 1032);

				expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
					SubscriptionStatus.PAST_DUE,
				);
				expect(await eventTypes(seeded.subscriptionId)).toContain(
					"subscription.updated",
				);
				expect(await eventTypes(seeded.invoiceId)).toContain(
					"invoice.payment_failed",
				);
				const attempt = await invoiceAttempt(seeded.invoiceId);
				expect(attempt?.attempt_count).toBe(1);
				expect(attempt?.next_payment_attempt?.getTime()).toBeGreaterThan(
					Date.now() + DAY_MS - 60_000,
				);
				const jobs = await dunningJobs();
				expect(jobs.map((job) => job.attempt)).toEqual([2]);
				expectDelay(jobs[0]?.delay ?? 0, 1);
				expect(await grantStatus(seeded.grantId)).toBe(
					BenefitGrantStatus.GRANTED,
				);
			},
		);

		test("a failed retry on a PAST_DUE subscription does not restart the chain", async () => {
			const seeded = await seedSubscription(SubscriptionStatus.PAST_DUE);
			await kit.pool.query(
				"update invoices set attempt_count = 2 where id = $1",
				[seeded.invoiceId],
			);
			const intentId = await seedProcessingIntent(
				seeded.customer,
				seeded.subscriptionId,
				seeded.invoiceId,
			);

			await callback(intentId, 1032);

			expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			expect(await eventTypes(seeded.invoiceId)).toContain(
				"invoice.payment_failed",
			);
			expect((await invoiceAttempt(seeded.invoiceId))?.attempt_count).toBe(2);
			expect(await dunningJobs()).toEqual([]);
		});

		test.each([SubscriptionStatus.PAST_DUE, SubscriptionStatus.UNPAID])(
			"paying the overdue invoice restores a %s subscription to ACTIVE with its benefits",
			async (status) => {
				const seeded = await seedSubscription(status);
				if (status === SubscriptionStatus.UNPAID) {
					await kit.pool.query(
						"update benefit_grants set status = 'REVOKED', revoked_at = now() where id = $1",
						[seeded.grantId],
					);
					await kit.pool.query(
						"update invoices set status = 'UNCOLLECTIBLE', marked_uncollectible_at = now() where id = $1",
						[seeded.invoiceId],
					);
				}
				const intentId = await seedProcessingIntent(
					seeded.customer,
					seeded.subscriptionId,
					seeded.invoiceId,
				);

				await callback(intentId, 0);

				expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
					SubscriptionStatus.ACTIVE,
				);
				expect(await eventTypes(seeded.subscriptionId)).toContain(
					"subscription.updated",
				);
				expect(await grantStatus(seeded.grantId)).toBe(
					BenefitGrantStatus.GRANTED,
				);
			},
		);

		test("paying one of two overdue invoices keeps the subscription PAST_DUE", async () => {
			const seeded = await seedSubscription(SubscriptionStatus.PAST_DUE);
			const other = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: seeded.customer.id,
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
			});
			await kit.pool.query(
				`update invoices
				   set status = 'OPEN', subscription_id = $2, subtotal = $3, total = $3,
				       amount_due = $3, finalized_at = now(),
				       number = 'T-' || right(replace(id::text, '-', ''), 16)
				 where id = $1`,
				[stripPrefix(other.id), seeded.subscriptionId, AMOUNT],
			);
			const intentId = await seedProcessingIntent(
				seeded.customer,
				seeded.subscriptionId,
				seeded.invoiceId,
			);

			await callback(intentId, 0);

			expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
				SubscriptionStatus.PAST_DUE,
			);
		});

		test.each([
			InvoiceStatus.VOID,
			InvoiceStatus.UNCOLLECTIBLE,
			InvoiceStatus.PAID,
		])(
			"the dunning chain stops without UNPAID or revocation once the invoice is %s",
			async (invoiceStatus) => {
				const seeded = await seedSubscription(SubscriptionStatus.PAST_DUE);
				await kit.pool.query("update invoices set status = $2 where id = $1", [
					seeded.invoiceId,
					invoiceStatus,
				]);

				await runDunning(seeded.subscriptionId, seeded.invoiceId, 2);
				await runDunning(
					seeded.subscriptionId,
					seeded.invoiceId,
					MAX_ATTEMPTS + 1,
				);

				expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
					SubscriptionStatus.PAST_DUE,
				);
				expect(await grantStatus(seeded.grantId)).toBe(
					BenefitGrantStatus.GRANTED,
				);
				expect(await dunningJobs()).toEqual([]);
				expect(await autoChargeJobs(seeded.invoiceId)).toEqual([]);
			},
		);

		test("retries wait 1, 3, 5 then 7 days, charge on attempts 2 to 4, and only then mark UNPAID", async () => {
			const seeded = await seedSubscription(SubscriptionStatus.ACTIVE);
			const intentId = await seedProcessingIntent(
				seeded.customer,
				seeded.subscriptionId,
				seeded.invoiceId,
			);
			await callback(intentId, 1032);
			const delays = [(await dunningJobs())[0]?.delay ?? 0];

			for (const attempt of [2, 3, 4]) {
				await queues.subscription.obliterate({ force: true });
				await queues.invoice.obliterate({ force: true });
				await runDunning(seeded.subscriptionId, seeded.invoiceId, attempt);
				expect(await autoChargeJobs(seeded.invoiceId)).toHaveLength(1);
				expect((await invoiceAttempt(seeded.invoiceId))?.attempt_count).toBe(
					attempt - 1,
				);
				await runQueuedAutoCharges(seeded.invoiceId);
				expect((await invoiceAttempt(seeded.invoiceId))?.attempt_count).toBe(
					attempt,
				);
				const prompted = await linkedIntent(seeded.invoiceId);
				await callback(prompted!.id, 1032);
				expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
					SubscriptionStatus.PAST_DUE,
				);
				const jobs = await dunningJobs();
				expect(jobs.map((job) => job.attempt)).toEqual([attempt + 1]);
				delays.push(jobs[0]?.delay ?? 0);
			}
			[1, 3, 5, 7].forEach((days, index) => {
				expectDelay(delays[index] ?? 0, days);
			});

			await runDunning(
				seeded.subscriptionId,
				seeded.invoiceId,
				MAX_ATTEMPTS + 1,
			);

			expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
				SubscriptionStatus.UNPAID,
			);
			expect(await grantStatus(seeded.grantId)).toBe(
				BenefitGrantStatus.REVOKED,
			);
		});

		test("the recovery sweep resumes the chain at the next attempt and its due time", async () => {
			const seeded = await seedSubscription(SubscriptionStatus.PAST_DUE);
			await kit.pool.query(
				"update invoices set attempt_count = 1 where id = $1",
				[seeded.invoiceId],
			);
			await runDunning(seeded.subscriptionId, seeded.invoiceId, 2);
			await runQueuedAutoCharges(seeded.invoiceId);
			await queues.subscription.obliterate({ force: true });

			const result = await enqueueDueSubscriptionDunning(
				kit.internalAdapter,
				queues,
				100,
			);

			expect(result).toEqual({ due: 1, enqueued: 1 });
			const jobs = await dunningJobs();
			expect(jobs.map((job) => job.attempt)).toEqual([3]);
			expectDelay(jobs[0]?.delay ?? 0, 3);
		});

		test("a dunning retry charges again even while the earlier auto-charge job is retained", async () => {
			const seeded = await seedSubscription(SubscriptionStatus.PAST_DUE);
			await kit.pool.query(
				"update invoices set attempt_count = 1 where id = $1",
				[seeded.invoiceId],
			);
			await enqueueInvoiceAutoCharge(queues, { invoice_id: seeded.invoiceId });

			await runDunning(seeded.subscriptionId, seeded.invoiceId, 2);

			expect(await autoChargeJobs(seeded.invoiceId)).toHaveLength(2);
		});

		test("a retry that finds a payment prompt still in flight sends nothing and spends no attempt", async () => {
			const seeded = await seedSubscription(SubscriptionStatus.PAST_DUE);
			await kit.pool.query(
				"update invoices set attempt_count = 2 where id = $1",
				[seeded.invoiceId],
			);
			const inFlight = await seedProcessingIntent(
				seeded.customer,
				seeded.subscriptionId,
				seeded.invoiceId,
			);

			await runDunning(seeded.subscriptionId, seeded.invoiceId, 3);
			await runQueuedAutoCharges(seeded.invoiceId);

			expect((await invoiceAttempt(seeded.invoiceId))?.attempt_count).toBe(2);
			expect(await linkedIntent(seeded.invoiceId)).toEqual({
				id: inFlight,
				status: PaymentIntentStatus.PROCESSING,
			});

			await callback(inFlight, 1032);
			expect((await dunningJobs()).map((job) => job.attempt)).toEqual([3]);
			await runDunning(seeded.subscriptionId, seeded.invoiceId, 3);
			await runQueuedAutoCharges(seeded.invoiceId);

			expect((await invoiceAttempt(seeded.invoiceId))?.attempt_count).toBe(3);
			const prompted = await linkedIntent(seeded.invoiceId);
			expect(prompted?.id).toBe(inFlight);
			expect(prompted?.status).toBe(PaymentIntentStatus.PROCESSING);
			expect(
				await kit.internalAdapter.listPaymentAttemptsForIntent(inFlight),
			).toHaveLength(1);
			expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
				SubscriptionStatus.PAST_DUE,
			);
		});

		test("running out of attempts marks the subscription UNPAID and its open invoice uncollectible", async () => {
			const seeded = await seedSubscription(SubscriptionStatus.PAST_DUE);
			await kit.pool.query(
				"update invoices set attempt_count = $2 where id = $1",
				[seeded.invoiceId, MAX_ATTEMPTS],
			);

			await runDunning(
				seeded.subscriptionId,
				seeded.invoiceId,
				MAX_ATTEMPTS + 1,
			);
			await runDunning(
				seeded.subscriptionId,
				seeded.invoiceId,
				MAX_ATTEMPTS + 1,
			);

			expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
				SubscriptionStatus.UNPAID,
			);
			const { rows } = await kit.pool.query<{ status: string }>(
				"select status from invoices where id = $1",
				[seeded.invoiceId],
			);
			expect(rows[0]?.status).toBe(InvoiceStatus.UNCOLLECTIBLE);
			expect(
				(await eventTypes(seeded.invoiceId)).filter(
					(type) => type === "invoice.marked_uncollectible",
				),
			).toHaveLength(1);
			expect(await grantStatus(seeded.grantId)).toBe(
				BenefitGrantStatus.REVOKED,
			);
			expect(await autoChargeJobs(seeded.invoiceId)).toEqual([]);
		});

		const passthrough = createPaymentMiddleware(async () => ({}));
		const routeLimiters = partialFake<RateLimiters>({
			read: passthrough,
			create: passthrough,
			update: passthrough,
			delete: passthrough,
		});

		const callRoute = async (
			endpoint: DunningRouteEndpoint,
			input: {
				params: Record<string, string>;
				body: JsonObject;
				context?: PaymentContext;
			},
		) => {
			// SAFETY: better-call endpoints are callable with a direct input object.
			const direct = endpoint as DirectEndpoint;
			// SAFETY: `asResponse: true` makes better-call resolve with a Response.
			const response = (await direct({
				method: "POST",
				params: input.params,
				body: input.body,
				context: input.context ?? context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
					headers: { "idempotency-key": crypto.randomUUID() },
				}),
				asResponse: true,
			})) as Response;
			// SAFETY: tested invoice and pay-link routes return a JSON object body.
			const body = (await response.json()) as JsonObject;
			return {
				status: response.status,
				body,
			};
		};

		const exhaustDunning = async () => {
			const seeded = await seedSubscription(SubscriptionStatus.PAST_DUE);
			await kit.pool.query(
				"update invoices set attempt_count = $2 where id = $1",
				[seeded.invoiceId, MAX_ATTEMPTS],
			);
			await runDunning(
				seeded.subscriptionId,
				seeded.invoiceId,
				MAX_ATTEMPTS + 1,
			);
			expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
				SubscriptionStatus.UNPAID,
			);
			return seeded;
		};

		const invoiceStatus = async (invoiceId: string) => {
			const { rows } = await kit.pool.query<{ status: string }>(
				"select status from invoices where id = $1",
				[invoiceId],
			);
			return rows[0]?.status;
		};

		test("paying an UNPAID subscription's uncollectible invoice with POST /invoices/:id/pay restores it to ACTIVE", async () => {
			const seeded = await exhaustDunning();
			const method = await kit.internalAdapter.findPaymentMethodByCustomerPayer(
				seeded.customer.id,
				{ type: "phone", value: seeded.customer.phone_number! },
			);

			const paid = await callRoute(payInvoice(routeLimiters), {
				params: { id: addPrefix("invoices", seeded.invoiceId) },
				body: { payment_method_id: method!.id },
				context: partialFake<PaymentContext>({
					...context,
					secret: "dunning-test-instance-secret-0123456789",
					options: {
						...context.options,
						redis: {
							consumeAll: async (buckets) =>
								buckets.map(() => ({ admitted: true })),
						},
					},
				}),
			});
			expect(paid.status).toBe(200);
			await callback(stripPrefix(String(paid.body.payment_intent_id)), 0);

			expect(await invoiceStatus(seeded.invoiceId)).toBe(InvoiceStatus.PAID);
			expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
				SubscriptionStatus.ACTIVE,
			);
			expect(await grantStatus(seeded.grantId)).toBe(
				BenefitGrantStatus.GRANTED,
			);
		});

		test("the payment link of an uncollectible send-invoice invoice starts a prompt that restores the subscription", async () => {
			const seeded = await exhaustDunning();
			const token = `pay_uncollectible_${seeded.invoiceId}`;
			await kit.pool.query(
				"update invoices set collection_method = 'SEND_INVOICE', payment_token = $2 where id = $1",
				[seeded.invoiceId, token],
			);
			const linkContext = partialFake<PaymentContext>({
				...context,
				secret: "test-secret",
				options: {
					...context.options,
					redis: {
						consumeAll: async (buckets) =>
							buckets.map(() => ({ admitted: true })),
					},
				},
			});

			const started = await callRoute(initiatePaymentByToken(routeLimiters), {
				params: { token },
				body: { phone_number: "0742643813" },
				context: linkContext,
			});
			expect([started.status, started.body.invoice_status]).toEqual([
				202,
				InvoiceStatus.UNCOLLECTIBLE,
			]);
			const { rows: intents } = await kit.pool.query<{ id: string }>(
				"select id from payment_intents where invoice_id = $1 and status = 'PROCESSING'",
				[seeded.invoiceId],
			);
			expect(intents).toHaveLength(1);
			await callback(intents[0]!.id, 0);

			expect(await invoiceStatus(seeded.invoiceId)).toBe(InvoiceStatus.PAID);
			expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
				SubscriptionStatus.ACTIVE,
			);
		});

		test("running out of attempts waits while a payment on the invoice is in flight", async () => {
			const seeded = await seedSubscription(SubscriptionStatus.PAST_DUE);
			await kit.pool.query(
				"update invoices set attempt_count = $2 where id = $1",
				[seeded.invoiceId, MAX_ATTEMPTS],
			);
			await seedProcessingIntent(
				seeded.customer,
				seeded.subscriptionId,
				seeded.invoiceId,
			);

			await expect(
				runDunning(seeded.subscriptionId, seeded.invoiceId, MAX_ATTEMPTS + 1),
			).rejects.toMatchObject({ errorCode: "PAYMENT_IN_PROGRESS" });

			expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			const { rows } = await kit.pool.query<{ status: string }>(
				"select status from invoices where id = $1",
				[seeded.invoiceId],
			);
			expect(rows[0]?.status).toBe(InvoiceStatus.OPEN);
		});

		test("the recovery sweep finds every PAST_DUE subscription's oldest open invoice past 100 invoices", async () => {
			const crowded = await seedSubscription(SubscriptionStatus.PAST_DUE);
			const extra = [];
			for (let i = 0; i < 101; i++) {
				extra.push(
					await kit.internalAdapter.createInvoice({
						currency: "KES",
						customer_id: crowded.customer.id,
						collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
					}),
				);
			}
			await kit.pool.query(
				`update invoices
				   set status = 'OPEN', subscription_id = $2, subtotal = $3, total = $3,
				       amount_due = $3, finalized_at = now(),
				       number = 'T-' || right(replace(id::text, '-', ''), 16),
				       created_at = now() + interval '1 minute'
				 where id = any($1)`,
				[
					extra.map((invoice) => stripPrefix(invoice.id)),
					crowded.subscriptionId,
					AMOUNT,
				],
			);
			await kit.pool.query(
				"update invoices set created_at = now() - interval '1 day' where id = $1",
				[crowded.invoiceId],
			);
			const sparse = await seedSubscription(SubscriptionStatus.PAST_DUE);

			const candidates =
				await kit.internalAdapter.findSubscriptionsDueForDunning(100);

			expect(
				candidates
					.map((candidate) => [
						stripPrefix(candidate.subscription_id),
						stripPrefix(candidate.invoice_id),
					])
					.sort(),
			).toEqual(
				[
					[crowded.subscriptionId, crowded.invoiceId],
					[sparse.subscriptionId, sparse.invoiceId],
				].sort(),
			);
		});
	},
);
