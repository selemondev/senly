import { EmailDeliveryError } from "@senly/email";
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
import { type Job, UnrecoverableError, Worker } from "bullmq";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { payInvoice } from "@/core/api/routes/invoices/index";
import { initiatePaymentByToken } from "@/core/api/routes/pay";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { enqueueInvoiceAutoCharge } from "@/core/queue/queues/jobs";
import { createQueues } from "@/core/queue/queues/queue.config";
import { handleInvoiceAutoCharge } from "@/core/queue/workers/invoices";
import { recoverInvoiceCharges } from "@/core/queue/workers/recover-invoice-charges";
import { dispatchRenewalReminder } from "@/core/queue/workers/renewal-reminders";
import {
	enqueueDueSubscriptionDunning,
	handleSubscriptionDunning,
	handleSubscriptionDunningReminder,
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
import { createSettlementFixture } from "@/test-support/configured-settlement";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";
import type { JsonObject } from "@/test-support/test-clock-harness";

const { settleConfiguredPrompt, settlementRegistry } =
	await createSettlementFixture();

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
			kit = await createTestDatabase(undefined, () => settlementRegistry);
			redis = await createTestRedis();
			queues = createQueues({
				connection: redis.connection,
				email: true,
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
				paymentRegistry: settlementRegistry,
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

		afterEach(() => vi.useRealTimers());
		const advanceToCheckpoint = async (invoiceId: string) => {
			const state =
				await kit.internalAdapter.findInvoiceDunningState(invoiceId);
			if (
				state?.next_payment_attempt &&
				state.next_payment_attempt.getTime() > Date.now()
			) {
				if (!vi.isFakeTimers()) vi.useFakeTimers({ toFake: ["Date"] });
				vi.setSystemTime(state.next_payment_attempt);
			}
		};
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
				provider: "daraja",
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
				   set status = $2, collection_method = 'SEND_INVOICE', days_until_due = null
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
				   set status = 'OPEN', collection_method = 'SEND_INVOICE', due_date = null,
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
				provider: "daraja",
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
			return settleConfiguredPrompt(context, {
				provider: "daraja",
				provider_account_id: "600000",
				payment_intent_id: intentId,
				provider_transaction_id: checkoutRequestId,
				provider_event_id: `EVT_${key}`,
				provider_event_payload_hash: `hash_${key}`,
				result_code: resultCode,
				result_description: resultCode === 0 ? "Success" : "Request cancelled",
				amount: AMOUNT,
			});
		};

		const runDunning = (
			subscriptionId: string,
			invoiceId: string,
			attempt: number,
			jobQueues: InternalQueues = queues,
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
				jobQueues,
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
				collection_method: CollectionMethod.SEND_INVOICE,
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

		test("keeps the 1, 3, 5 and 7 day schedule without initiating another mobile payment", async () => {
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
				await advanceToCheckpoint(seeded.invoiceId);
				await runDunning(seeded.subscriptionId, seeded.invoiceId, attempt);
				expect(await autoChargeJobs(seeded.invoiceId)).toEqual([]);
				expect((await invoiceAttempt(seeded.invoiceId))?.attempt_count).toBe(
					attempt,
				);
				expect((await linkedIntent(seeded.invoiceId))?.status).not.toBe(
					PaymentIntentStatus.PROCESSING,
				);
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

			await advanceToCheckpoint(seeded.invoiceId);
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

		test("invoice counts only prompts dispatched to the provider", async () => {
			const { customer, subscriptionId, invoiceId } = await seedSubscription(
				SubscriptionStatus.PAST_DUE,
			);
			const intentId = await seedProcessingIntent(
				customer,
				subscriptionId,
				invoiceId,
			);
			const blocked = await kit.internalAdapter.createPaymentAttempt({
				payment_intent_id: intentId,
				provider: "daraja",
				network: "mpesa",
				flow: "PUSH_PROMPT",
				status: "STARTED",
				amount: AMOUNT,
				currency: Currency.KES,
				asset_id: Currency.KES,
				asset_symbol: Currency.KES,
				asset_decimals: 2,
				asset_unit: Currency.KES,
				asset_amount: BigInt(AMOUNT),
				asset_offset: 0n,
				asset_amount_received: 0n,
				payer_type: "phone",
				payer_identifier: customer.phone_number ?? "+254700000000",
				account: "600000",
				raw: {},
			});
			expect(
				(await kit.internalAdapter.findInvoiceById(invoiceId))?.attempt_count,
			).toBe(0);
			await kit.pool.query(
				"update payment_attempts set sent_at = now() where id = $1",
				[stripPrefix(blocked.id)],
			);
			expect(
				(await kit.internalAdapter.findInvoiceById(invoiceId))?.attempt_count,
			).toBe(1);
			const listed = await kit.internalAdapter.listInvoices(
				10,
				undefined,
				undefined,
				{ subscription_id: subscriptionId },
			);
			expect(listed.data).toMatchObject([
				{ attempt_count: 1, next_payment_attempt: null },
			]);
		});

		test("early jobs cannot skip a reminder or revoke access during grace", async () => {
			const seeded = await seedSubscription(SubscriptionStatus.PAST_DUE);
			for (const cursor of [1, MAX_ATTEMPTS]) {
				await kit.pool.query(
					"update invoices set attempt_count=$2,next_payment_attempt=now()+interval '1 day',dunning_started_at=now()-interval '1 day' where id=$1",
					[seeded.invoiceId, cursor],
				);
				await runDunning(seeded.subscriptionId, seeded.invoiceId, cursor + 1);
				expect((await invoiceAttempt(seeded.invoiceId))?.attempt_count).toBe(
					cursor,
				);
				expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
					SubscriptionStatus.PAST_DUE,
				);
				expect(await grantStatus(seeded.grantId)).toBe(
					BenefitGrantStatus.GRANTED,
				);
			}
		});
		test("a promoted reminder cannot email before the lead time", async () => {
			const seeded = await seedSubscription(SubscriptionStatus.PAST_DUE);
			await kit.pool.query(
				"update invoices set attempt_count=1,next_payment_attempt=now()+interval '3 days',dunning_started_at=now()-interval '1 day' where id=$1",
				[seeded.invoiceId],
			);
			await handleSubscriptionDunningReminder(
				context,
				partialFake<Job<SubscriptionJobData>>({
					id: "early-reminder",
					data: {
						type: "dunning_reminder",
						data: {
							subscription_id: seeded.subscriptionId,
							invoice_id: seeded.invoiceId,
							attempt: 2,
						},
					},
				}),
				kit.internalAdapter,
				queues,
				kit.adapter,
				DEFAULT_VERSION,
			);
			expect(await queues.email!.getJobs(["waiting", "delayed"])).toEqual([]);
			expect(await eventTypes(seeded.invoiceId)).not.toContain(
				"invoice.payment_reminder",
			);
		});
		test.each(["lost", "failed"])(
			"the recovery sweep restores a %s reminder once without another billing event",
			async (outcome) => {
				const seeded = await seedSubscription(SubscriptionStatus.PAST_DUE);
				await kit.pool.query(
					"update invoices set attempt_count=1,next_payment_attempt=now()-interval '1 second',dunning_started_at=now()-interval '1 day',last_failure_code='provider_timeout' where id=$1",
					[seeded.invoiceId],
				);
				await runDunning(seeded.subscriptionId, seeded.invoiceId, 2);
				if (outcome === "lost") await queues.email!.obliterate({ force: true });
				else {
					const failed = Promise.withResolvers<void>();
					const worker = new Worker(
						queues.email!.name,
						async () => {
							throw new UnrecoverableError("Email attempts exhausted");
						},
						{ connection: redis.connection, autorun: false },
					);
					worker.once("failed", () => failed.resolve());
					try {
						void worker.run();
						await failed.promise;
					} finally {
						await worker.close();
					}
					expect(await queues.email!.getFailedCount()).toBe(1);
				}
				await kit.pool.query(
					"update plugin_hook_deliveries set created_at=now()-interval '5 minutes'",
				);
				await recoverInvoiceCharges(context, kit.internalAdapter, queues);
				await recoverInvoiceCharges(context, kit.internalAdapter, queues);
				expect(
					(await queues.email!.getJobs(["waiting", "delayed"])).map(
						(job) => job.data.type,
					),
				).toEqual(["invoice.payment_retry_upcoming"]);
				expect(
					(await eventTypes(seeded.invoiceId)).filter(
						(type) => type === "invoice.payment_reminder",
					),
				).toHaveLength(1);
				expect(await autoChargeJobs(seeded.invoiceId)).toEqual([]);
			},
		);
		test.each(["paid", "changed recipient", "disabled"])(
			"suppresses a queued reminder when the invoice or delivery policy changes (%s)",
			async (change) => {
				const seeded = await seedSubscription(SubscriptionStatus.PAST_DUE);
				await kit.pool.query(
					"update invoices set attempt_count=1,next_payment_attempt=now()-interval '1 second',dunning_started_at=now()-interval '1 day',last_failure_code='provider_timeout' where id=$1",
					[seeded.invoiceId],
				);
				await runDunning(seeded.subscriptionId, seeded.invoiceId, 2);
				const [job] = await queues.email!.getJobs(["waiting"]);
				if (!job) throw new Error("Missing renewal reminder");
				const deliveryContext =
					change === "disabled"
						? {
								...context,
								dunning: resolveDunningConfig({
									emails: { retryUpcoming: false },
								}),
							}
						: context;
				const store = { ...kit.internalAdapter };
				let changed = false;
				store.findPaymentIntentsByInvoice = async (id: string) => {
					const intents =
						await kit.internalAdapter.findPaymentIntentsByInvoice(id);
					if (!changed) {
						changed = true;
						if (change === "paid")
							await callback(
								await seedProcessingIntent(
									seeded.customer,
									seeded.subscriptionId,
									seeded.invoiceId,
								),
								0,
							);
						if (change === "changed recipient")
							await kit.pool.query(
								"update customers set email='changed@example.com' where id=$1",
								[stripPrefix(seeded.customer.id)],
							);
					}
					return intents;
				};
				const sent: string[] = [];
				await dispatchRenewalReminder(
					deliveryContext,
					store,
					job.data,
					async () => async () => sent.push(job.data.to),
					async () => {
						throw new Error("Unexpected deferral");
					},
				);
				expect(sent).toEqual([]);
				expect(await autoChargeJobs(seeded.invoiceId)).toEqual([]);
			},
		);
		const queuedReminder = async () => {
			const { subscriptionId, invoiceId } = await seedSubscription(
				SubscriptionStatus.PAST_DUE,
			);
			await kit.pool.query(
				"update invoices set attempt_count=1,next_payment_attempt=now()+interval '12 hours',dunning_started_at=now()-interval '1 day',last_failure_code='provider_timeout' where id=$1",
				[invoiceId],
			);
			await handleSubscriptionDunningReminder(
				context,
				partialFake<Job<SubscriptionJobData>>({
					id: "scheduled-reminder",
					data: {
						type: "dunning_reminder",
						data: {
							subscription_id: subscriptionId,
							invoice_id: invoiceId,
							attempt: 2,
						},
					},
				}),
				kit.internalAdapter,
				queues,
				kit.adapter,
				DEFAULT_VERSION,
			);
			const [job] = await queues.email!.getJobs(["waiting"]);
			if (!job) throw new Error("Missing renewal reminder");
			return { invoiceId, reminder: job.data };
		};
		const noDelay = async () => {
			throw new Error("Unexpected deferral");
		};
		test.each(["shorter lead", "postponed checkpoint"])(
			"delivers once at the revised reminder time (%s)",
			async (change) => {
				const { invoiceId, reminder } = await queuedReminder();
				const postponed = change === "postponed checkpoint";
				const checkpoint =
					reminder.data.next_attempt_at + (postponed ? 84 * 3600 : 0);
				const leadHours = postponed ? 24 : 1;
				const due = new Date((checkpoint - leadHours * 3600) * 1000);
				await kit.pool.query(
					"update invoices set next_payment_attempt=to_timestamp($2) where id=$1",
					[invoiceId, checkpoint],
				);
				const ctx = {
					...context,
					dunning: resolveDunningConfig({
						retryHours: { start: 0, end: 24 },
						spreadMinutes: 0,
						emails: { retryUpcoming: { leadHours } },
					}),
				};
				const send = vi.fn(async () => true);
				const prepare = vi.fn(async () => send);
				const delayed = new Error("delay");
				await expect(
					dispatchRenewalReminder(
						ctx,
						kit.internalAdapter,
						reminder,
						prepare,
						async (at) => {
							expect(at).toEqual(due);
							throw delayed;
						},
					),
				).rejects.toThrow(delayed);
				expect(prepare).not.toHaveBeenCalled();
				vi.useFakeTimers({ toFake: ["Date"] });
				vi.setSystemTime(due);
				await queues.email!.obliterate({ force: true });
				await recoverInvoiceCharges(ctx, kit.internalAdapter, queues);
				const [recovered] = await queues.email!.getJobs(["waiting"]);
				if (!recovered) throw new Error("Postponed reminder lost");
				await dispatchRenewalReminder(
					ctx,
					kit.internalAdapter,
					recovered.data,
					async () => send,
					noDelay,
				);
				expect(send).toHaveBeenCalledTimes(1);
				expect(await autoChargeJobs(invoiceId)).toEqual([]);
			},
		);
		test("a second worker cannot repeat an unconfirmed provider handoff", async () => {
			const { reminder } = await queuedReminder();
			const send = vi.fn(async () => {
				throw new Error("acknowledgement lost");
			});
			await expect(
				dispatchRenewalReminder(
					context,
					kit.internalAdapter,
					reminder,
					async () => send,
					noDelay,
				),
			).rejects.toThrow("acknowledgement lost");
			await dispatchRenewalReminder(
				context,
				kit.internalAdapter,
				reminder,
				async () => send,
				noDelay,
			);
			expect(send).toHaveBeenCalledTimes(1);
			expect(
				(
					await kit.pool.query(
						"select status from plugin_hook_deliveries where id=$1",
						[reminder.delivery_id],
					)
				).rows,
			).toEqual([{ status: "failed" }]);
		});
		test.each([true, false])(
			"a rejected handoff retries only if explicitly safe (retryable=%s)",
			async (retryable) => {
				const { reminder } = await queuedReminder();
				let sends = 0;
				const send = async () => {
					if (++sends === 1)
						throw new EmailDeliveryError("rejected", {
							provider: "test",
							retryable,
						});
				};
				await expect(
					dispatchRenewalReminder(
						context,
						kit.internalAdapter,
						reminder,
						async () => send,
						noDelay,
					),
				).rejects.toThrow("rejected");
				await dispatchRenewalReminder(
					context,
					kit.internalAdapter,
					reminder,
					async () => send,
					noDelay,
				);
				expect(sends).toBe(retryable ? 2 : 1);
			},
		);
		test("a postponed checkpoint cannot extend a provider key after handoff", async () => {
			const { invoiceId, reminder } = await queuedReminder();
			const send = vi.fn(async () => {
				throw new Error("missing response");
			});
			const deliver = () =>
				dispatchRenewalReminder(
					context,
					kit.internalAdapter,
					reminder,
					async () => send,
					noDelay,
					true,
				);
			await expect(deliver()).rejects.toThrow("missing response");
			await kit.pool.query(
				"update invoices set next_payment_attempt=now()+interval '4 days' where id=$1",
				[invoiceId],
			);
			vi.useFakeTimers({ toFake: ["Date"] });
			vi.setSystemTime(Date.now() + 3 * DAY_MS + 5000);
			await expect(deliver()).rejects.toThrow("delivery window expired");
			expect(send).toHaveBeenCalledTimes(1);
		});
		test("replaying the final reminder leaves the customer the full grace period", async () => {
			const seeded = await seedSubscription(SubscriptionStatus.PAST_DUE);
			await kit.pool.query(
				"update invoices set attempt_count = 2, next_payment_attempt = now() - interval '1 second', dunning_started_at = now() - interval '9 days', last_failure_code = null where id = $1",
				[seeded.invoiceId],
			);
			await runDunning(seeded.subscriptionId, seeded.invoiceId, 3);
			await runDunning(seeded.subscriptionId, seeded.invoiceId, 3);
			expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			expect(await grantStatus(seeded.grantId)).toBe(
				BenefitGrantStatus.GRANTED,
			);
			expect(await invoiceStatus(seeded.invoiceId)).toBe(InvoiceStatus.OPEN);
			expect(
				(
					await queues.email!.getJobs(["waiting", "delayed", "prioritized"])
				).map((job) => job.data.type),
			).toEqual(["invoice.payment_retry_upcoming"]);
		});

		test.each(["available", "offline", "lost acknowledgement"])(
			"a short interval sends one link without collection when the email queue is %s",
			async (mode) => {
				const seeded = await seedSubscription(SubscriptionStatus.PAST_DUE);
				await kit.pool.query(
					"update invoices set attempt_count = 1, next_payment_attempt = now() - interval '1 second', dunning_started_at = now() - interval '1 hour', last_failure_code = 'provider_timeout' where id = $1",
					[seeded.invoiceId],
				);
				if (mode !== "available") {
					const queue = queues.email!;
					const add = queue.add.bind(queue);
					const interrupted = vi
						.spyOn(queue, "add")
						.mockImplementationOnce(async (...args) => {
							if (mode === "lost acknowledgement") await add(...args);
							throw new Error("Email queue disconnected");
						});
					try {
						await expect(
							runDunning(seeded.subscriptionId, seeded.invoiceId, 2),
						).rejects.toThrow("Email queue disconnected");
					} finally {
						interrupted.mockRestore();
					}
				}
				await runDunning(seeded.subscriptionId, seeded.invoiceId, 2);
				await runDunning(seeded.subscriptionId, seeded.invoiceId, 2);
				const emails = await queues.email!.getJobs([
					"waiting",
					"delayed",
					"prioritized",
				]);
				expect(emails.map((job) => job.data)).toMatchObject([
					{
						type: "invoice.payment_retry_upcoming",
						data: {
							auto_charge: false,
							currency: "KES",
							payment_link: expect.stringContaining("/pay/pay_"),
						},
					},
				]);
				const publicState = { attempt_count: 0, next_payment_attempt: null };
				expect(
					await kit.internalAdapter.findInvoiceById(seeded.invoiceId),
				).toMatchObject(publicState);
				const listed = await kit.internalAdapter.listInvoices(
					10,
					undefined,
					undefined,
					{ subscription_id: seeded.subscriptionId },
				);
				expect(listed.data).toMatchObject([publicState]);
				const { rows } = await kit.pool.query(
					"select type,data from events where object_id = $1 and type in ('invoice.payment_reminder', 'invoice.payment_retry_upcoming')",
					[seeded.invoiceId],
				);
				expect(rows).toMatchObject([
					{
						type: "invoice.payment_reminder",
						data: {
							invoice: publicState,
							reminder_number: 1,
							final_reminder: false,
						},
					},
				]);
				expect(await autoChargeJobs(seeded.invoiceId)).toEqual([]);
			},
		);

		test("a dunning retry leaves an earlier auto-charge job alone", async () => {
			const seeded = await seedSubscription(SubscriptionStatus.PAST_DUE);
			await kit.pool.query(
				"update invoices set attempt_count = 1 where id = $1",
				[seeded.invoiceId],
			);
			await enqueueInvoiceAutoCharge(queues, { invoice_id: seeded.invoiceId });

			await runDunning(seeded.subscriptionId, seeded.invoiceId, 2);

			expect(await autoChargeJobs(seeded.invoiceId)).toHaveLength(1);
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
			await advanceToCheckpoint(seeded.invoiceId);
			await runDunning(seeded.subscriptionId, seeded.invoiceId, 3);
			await runQueuedAutoCharges(seeded.invoiceId);

			expect((await invoiceAttempt(seeded.invoiceId))?.attempt_count).toBe(3);
			expect((await linkedIntent(seeded.invoiceId))?.status).not.toBe(
				PaymentIntentStatus.PROCESSING,
			);
			expect(await autoChargeJobs(seeded.invoiceId)).toEqual([]);
			expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
				SubscriptionStatus.PAST_DUE,
			);
		});

		test("missing email delivery blocks reminders and the end action for a past-due mobile invoice", async () => {
			const seeded = await seedSubscription(SubscriptionStatus.PAST_DUE);
			for (const cursor of [0, MAX_ATTEMPTS]) {
				await kit.pool.query(
					"update invoices set attempt_count = $2 where id = $1",
					[seeded.invoiceId, cursor],
				);
				await expect(
					runDunning(seeded.subscriptionId, seeded.invoiceId, cursor + 1, {
						...queues,
						email: undefined,
					}),
				).rejects.toThrow("No email adapter");
				expect((await invoiceAttempt(seeded.invoiceId))?.attempt_count).toBe(
					cursor,
				);
				expect(await subscriptionStatus(seeded.subscriptionId)).toBe(
					SubscriptionStatus.PAST_DUE,
				);
				expect(await grantStatus(seeded.grantId)).toBe(
					BenefitGrantStatus.GRANTED,
				);
			}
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
						collection_method: CollectionMethod.SEND_INVOICE,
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
