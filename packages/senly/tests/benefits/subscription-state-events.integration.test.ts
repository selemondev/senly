import {
	BenefitFulfillmentStatus,
	BenefitGrantStatus,
	BenefitType,
	CollectionMethod,
	Currency,
	EventsEnum,
	Model,
	PaymentIntentStatus,
	Price,
	Product,
	SubscriptionStatus,
	UsageAggregation,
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
import { setEntitlementOverride } from "@/core/api/routes/subscriptions/entitlement-overrides";
import {
	cancelSubscription,
	createSubscription,
	pauseSubscription,
	resumeSubscription,
	updateSubscription,
} from "@/core/api/routes/subscriptions/index";
import { grantBenefitsForPurchase } from "@/core/benefits/grant-service";
import type { JsonRecordValue } from "@/core/db/adapters/internal/adapter-types";
import { stripPrefix } from "@/core/db/utils";
import { createQueues } from "@/core/queue/queues/queue.config";
import { handleBenefitFulfillmentSweep } from "@/core/queue/workers/benefit-fulfillment";
import { handlePaymentCallbackDurable } from "@/core/queue/workers/payments";
import {
	handleSubscriptionCancel,
	handleSubscriptionDunning,
	handleSubscriptionPause,
	handleSubscriptionRenewal,
	handleSubscriptionResume,
	handleSubscriptionTrialEnd,
} from "@/core/queue/workers/subscriptions";
import {
	meterCreateSchema,
	priceCreateSchema,
	productCreateRequestSchema,
	usageAlertCreateSchema,
} from "@/core/schemas";
import { resolveDunningConfig } from "@/core/subscriptions/retry-policy";
import type { PaymentContext } from "@/core/types/context";
import type {
	InternalQueues,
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

const skip = integrationUnavailableReason();
const DAY_MS = 24 * 60 * 60 * 1000;
const AMOUNT = 40_000;
const MAX_DUNNING_ATTEMPTS = 4;

const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
const createSubscriptionRoute = createSubscription(
	rateLimiters,
) as DirectEndpoint;
// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
const updateSubscriptionRoute = updateSubscription(
	rateLimiters,
) as DirectEndpoint;
// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
const cancelSubscriptionRoute = cancelSubscription(
	rateLimiters,
) as DirectEndpoint;
// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
const pauseSubscriptionRoute = pauseSubscription(
	rateLimiters,
) as DirectEndpoint;
// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
const resumeSubscriptionRoute = resumeSubscription(
	rateLimiters,
) as DirectEndpoint;
// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
const setEntitlementOverrideRoute = setEntitlementOverride(
	rateLimiters,
) as DirectEndpoint;

describe.skipIf(skip !== null)(
	"customer.state_changed from subscription changes (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			redis = await createTestRedis();
			queues = createQueues({
				email: true,
				connection: redis.connection,
				prefix: `test-state-events-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
			context = partialFake<PaymentContext & { requestId: string }>({
				options: { version: DEFAULT_VERSION },
				version: DEFAULT_VERSION,
				appName: "test",
				dunning: resolveDunningConfig(undefined),
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: queues,
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "subscription-state-events-test",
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

		const invoke = async (
			endpoint: DirectEndpoint,
			input: {
				method: "POST" | "PUT";
				body: Record<string, JsonRecordValue>;
				params?: Record<string, string>;
			},
		) => {
			const response = await endpoint({
				...input,
				context,
				request: new Request("https://merchant.example.com", {
					method: input.method,
					headers: { "idempotency-key": crypto.randomUUID() },
				}),
				asResponse: true,
			});
			if (!(response instanceof Response)) {
				throw new TypeError("route did not return a Response");
			}
			// SAFETY: subscription routes return a JSON object carrying id and status.
			const body = (await response.json()) as { id: string; status: string };
			return {
				status: response.status,
				body,
			};
		};

		const job = (id: string, data: SubscriptionJobData) =>
			partialFake<Job<SubscriptionJobData>>({ id, data });

		let seq = 0;
		const seedPlan = async () => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `state-events-${Date.now()}-${seq}@example.com`,
				first_name: "Wambui",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `State plan ${Date.now()}-${seq}`,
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
			return { customer, product, price };
		};

		const seedSubscription = async (options: { trialDays?: number } = {}) => {
			const plan = await seedPlan();
			const subscriptionInput: Parameters<
				typeof kit.internalAdapter.createSubscription
			>[0] = {
				customer_id: plan.customer.id,
				items: [{ price_id: plan.price.id, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			};
			if (options.trialDays) {
				subscriptionInput.trial_period_days = options.trialDays;
			}
			const subscription =
				await kit.internalAdapter.createSubscription(subscriptionInput);
			return { ...plan, subscription, key: stripPrefix(subscription.id) };
		};

		const seedActiveSubscription = async () => {
			const seeded = await seedSubscription();
			await kit.pool.query(
				"update subscriptions set status = 'ACTIVE' where id = $1",
				[seeded.key],
			);
			const { rows } = await kit.pool.query<{ id: string }>(
				"select id from invoices where subscription_id = $1",
				[seeded.key],
			);
			const invoiceId = rows[0]?.id;
			if (!invoiceId) throw new Error("the subscription has no invoice");
			await kit.internalAdapter.finalizeInvoice(invoiceId);
			return seeded;
		};

		const seedChargedSubscription = async (status: SubscriptionStatus) => {
			const seeded = await seedSubscription();
			await kit.pool.query(
				`update subscriptions
				   set status = $2, collection_method = 'SEND_INVOICE', days_until_due = null
				 where id = $1`,
				[seeded.key, status],
			);
			const { rows } = await kit.pool.query<{ id: string }>(
				"select id from invoices where subscription_id = $1",
				[seeded.key],
			);
			const invoiceId = rows[0]?.id;
			if (!invoiceId) throw new Error("the subscription has no invoice");
			await kit.pool.query(
				`update invoices
				   set status = 'OPEN', collection_method = 'SEND_INVOICE', due_date = null,
				       subtotal = $2, total = $2, amount_due = $2,
				       finalized_at = now(), updated_at = now(),
				       number = 'INV-T' || substr(md5(id::text), 1, 8)
				 where id = $1`,
				[invoiceId, AMOUNT],
			);
			return { ...seeded, invoiceId };
		};

		const seedProcessingIntent = async (seeded: {
			customer: { id: string; phone_number?: string | null };
			key: string;
			invoiceId: string;
		}) => {
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: AMOUNT,
				currency: Currency.KES,
				phone_number: seeded.customer.phone_number ?? "+254700000000",
				customer_id: seeded.customer.id,
				provider: "DARAJA",
				invoice_id: seeded.invoiceId,
				subscription_id: seeded.key,
			});
			await kit.pool.query(
				"update payment_intents set status = $2 where id = $1",
				[stripPrefix(intent.id), PaymentIntentStatus.PROCESSING],
			);
			await kit.pool.query(
				"update invoices set payment_intent_id = $2 where id = $1",
				[seeded.invoiceId, stripPrefix(intent.id)],
			);
			return stripPrefix(intent.id);
		};

		const paymentCallback = (intentId: string, resultCode: number) =>
			handlePaymentCallbackDurable(
				{
					provider: "DARAJA",
					provider_account_id: "600000",
					payment_intent_id: intentId,
					provider_transaction_id: `ws_CO_${intentId}`,
					provider_event_id: `EVT_${intentId}`,
					provider_event_payload_hash: `hash_${intentId}`,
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

		const subscriptionStatus = async (key: string) => {
			const { rows } = await kit.pool.query<{ status: string }>(
				"select status from subscriptions where id = $1",
				[key],
			);
			return rows[0]?.status;
		};

		const txOfEvent = async (type: string, objectId: string) => {
			const { rows } = await kit.pool.query<{ tx: string }>(
				"select xmin::text as tx from events where type = $1 and object_id = $2 order by created_at desc limit 1",
				[type, stripPrefix(objectId)],
			);
			const tx = rows[0]?.tx;
			if (!tx) throw new Error(`no ${type} event for ${objectId}`);
			return tx;
		};

		const txOfRow = async (
			table: "subscriptions" | "benefit_fulfillments",
			id: string,
		) => {
			const { rows } = await kit.pool.query<{ tx: string }>(
				`select xmin::text as tx from ${table} where id = $1`,
				[stripPrefix(id)],
			);
			const tx = rows[0]?.tx;
			if (!tx) throw new Error(`no ${table} row ${id}`);
			return tx;
		};

		const stateCustomersInTx = async (tx: string) => {
			const { rows } = await kit.pool.query<{ customer_id: string }>(
				"select data->>'customer_id' as customer_id from events where type = $1 and xmin::text = $2",
				[EventsEnum.CUSTOMER_STATE_CHANGED, tx],
			);
			return rows.map((row) => row.customer_id);
		};

		const stateVersions = async (customerId: string) => {
			const { rows } = await kit.pool.query<{ version: number }>(
				`select (data->>'version')::int as version from events
				 where type = $1 and data->>'customer_id' = $2
				 order by (data->>'version')::int`,
				[EventsEnum.CUSTOMER_STATE_CHANGED, customerId],
			);
			return rows.map((row) => row.version);
		};

		const deadlocks = async () => {
			const { rows } = await kit.pool.query<{ deadlocks: string }>(
				"select deadlocks from pg_stat_database where datname = current_database()",
			);
			return Number(rows[0]?.deadlocks ?? 0);
		};

		const expectOneStateEventWith = async (
			eventType: string,
			objectId: string,
			customerId: string,
		) => {
			expect(
				await stateCustomersInTx(await txOfEvent(eventType, objectId)),
			).toEqual([customerId]);
		};

		describe("API routes", () => {
			test("create writes one state_changed with subscription.created", async () => {
				const { customer, price } = await seedPlan();

				const created = await invoke(createSubscriptionRoute, {
					method: "POST",
					body: {
						customer_id: customer.id,
						items: [{ price_id: price.id, quantity: 1 }],
						collection_method: CollectionMethod.SEND_INVOICE,
						days_until_due: 7,
					},
				});

				expect(created.body.id).toMatch(/^sub_/);
				expect(
					await subscriptionStatus(stripPrefix(created.body.id)),
				).toBeDefined();
				await expectOneStateEventWith(
					EventsEnum.SUBSCRIPTION_CREATED,
					created.body.id,
					customer.id,
				);
			});

			test("update with cancel_at_period_end writes one state_changed with subscription.updated", async () => {
				const { customer, subscription } = await seedActiveSubscription();

				const updated = await invoke(updateSubscriptionRoute, {
					method: "PUT",
					params: { id: subscription.id },
					body: { cancel_at_period_end: true },
				});

				expect(updated.status).toBe(200);
				await expectOneStateEventWith(
					EventsEnum.SUBSCRIPTION_UPDATED,
					subscription.id,
					customer.id,
				);
			});

			test("cancel writes one state_changed with subscription.canceled", async () => {
				const { customer, subscription, key } = await seedActiveSubscription();

				const canceled = await invoke(cancelSubscriptionRoute, {
					method: "POST",
					params: { id: subscription.id },
					body: { cancel_at_period_end: false, prorate: false },
				});

				expect(canceled.status).toBe(200);
				expect(await subscriptionStatus(key)).toBe(SubscriptionStatus.CANCELED);
				await expectOneStateEventWith(
					EventsEnum.SUBSCRIPTION_CANCELED,
					subscription.id,
					customer.id,
				);
			});

			test("pause writes one state_changed with subscription.paused", async () => {
				const { customer, subscription, key } = await seedActiveSubscription();

				const paused = await invoke(pauseSubscriptionRoute, {
					method: "POST",
					params: { id: subscription.id },
					body: { pause_behavior: "KEEP_AS_DRAFT" },
				});

				expect(paused.status).toBe(200);
				expect(await subscriptionStatus(key)).toBe(SubscriptionStatus.PAUSED);
				await expectOneStateEventWith(
					EventsEnum.SUBSCRIPTION_PAUSED,
					subscription.id,
					customer.id,
				);
			});

			test("resume writes one state_changed with subscription.resumed", async () => {
				const { customer, subscription, key } = await seedActiveSubscription();
				await invoke(pauseSubscriptionRoute, {
					method: "POST",
					params: { id: subscription.id },
					body: { pause_behavior: "KEEP_AS_DRAFT" },
				});

				const resumed = await invoke(resumeSubscriptionRoute, {
					method: "POST",
					params: { id: subscription.id },
					body: { proration_behavior: "NONE" },
				});

				expect(resumed.status).toBe(200);
				expect(await subscriptionStatus(key)).toBe(SubscriptionStatus.ACTIVE);
				await expectOneStateEventWith(
					EventsEnum.SUBSCRIPTION_RESUMED,
					subscription.id,
					customer.id,
				);
				expect(await stateVersions(customer.id)).toEqual([1, 2]);
			});

			test("an immediate cancel and a credits grant for one customer and meter at the same time do not deadlock", async () => {
				const deadlocksBefore = await deadlocks();

				for (let iteration = 0; iteration < 10; iteration++) {
					seq += 1;
					const key = `${Date.now()}_${seq}`;
					const meter = await kit.internalAdapter.createMeter(
						meterCreateSchema.parse({
							name: `Calls ${key}`,
							slug: `calls_${key}`,
							event_name: `calls.${key}`,
							aggregation: UsageAggregation.SUM,
							aggregation_property: "quantity",
							active: true,
						}),
					);
					const product = await kit.internalAdapter.createProduct(
						productCreateRequestSchema.parse({
							name: `Metered plan ${key}`,
							type: Product.SERVICE,
						}),
					);
					const price = await kit.internalAdapter.createPrice(
						priceCreateSchema.parse({
							product_id: product.id,
							meter_id: meter.id,
							unit_amount: 100,
							currency: Currency.KES,
							type: Price.METERED,
							pricing_model: Model.PER_UNIT,
							usage_aggregation: UsageAggregation.SUM,
							billing_interval: "MONTH",
							billing_interval_count: 1,
						}),
					);
					const externalId = `ext-${key}`;
					const customer = await kit.internalAdapter.createCustomer({
						email: `state-credits-${key}@example.com`,
						first_name: "Wambui",
						phone_number: `+2547${String(seq).padStart(8, "0")}`,
						external_id: externalId,
					});
					const subscription = await kit.internalAdapter.createSubscription({
						customer_id: customer.id,
						items: [{ price_id: price.id, quantity: 1 }],
						collection_method: CollectionMethod.SEND_INVOICE,
						days_until_due: 7,
						cancel_at_period_end: false,
					});
					await kit.pool.query(
						`update subscriptions
						   set status = 'ACTIVE', current_period_start = $2, current_period_end = $3
						 where id = $1`,
						[
							stripPrefix(subscription.id),
							new Date(Date.now() - 10 * DAY_MS),
							new Date(Date.now() + 20 * DAY_MS),
						],
					);
					await kit.internalAdapter.createUsageEvent({
						external_customer_id: externalId,
						event_name: meter.event_name,
						properties: { quantity: 7 },
						idempotency_key: `usage-${key}`,
						timestamp: new Date(Date.now() - DAY_MS),
					});
					await kit.internalAdapter.insertCustomerMeterCredit({
						customer_id: customer.id,
						meter_id: meter.id,
						amount: 100,
					});
					const benefit = await kit.internalAdapter.createBenefit({
						type: BenefitType.CREDITS,
						name: `100 credits ${key}`,
						slug: `state-credits-${key}`,
						properties: { meter_slug: meter.slug, units: 100 },
					});
					const intent = await kit.internalAdapter.createPaymentIntent({
						amount: AMOUNT,
						currency: Currency.KES,
						phone_number: customer.phone_number ?? "+254700000000",
						customer_id: customer.id,
						provider: "DARAJA",
					});
					await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
						intent.id,
						[PaymentIntentStatus.REQUIRES_CONFIRMATION],
						{ status: PaymentIntentStatus.SUCCEEDED, completed_at: new Date() },
					);

					const [canceled] = await Promise.all([
						invoke(cancelSubscriptionRoute, {
							method: "POST",
							params: { id: subscription.id },
							body: { cancel_at_period_end: false, prorate: false },
						}),
						grantBenefitsForPurchase(context, {
							customerId: customer.id,
							benefitIds: [benefit.id],
							paymentIntentId: intent.id,
						}),
					]);

					expect(canceled.status).toBe(200);
					expect(await subscriptionStatus(stripPrefix(subscription.id))).toBe(
						SubscriptionStatus.CANCELED,
					);
					const grants = await kit.pool.query<{ status: string }>(
						"select status from benefit_grants where customer_id = $1",
						[stripPrefix(customer.id)],
					);
					expect(grants.rows.map((row) => row.status)).toEqual([
						BenefitGrantStatus.GRANTED,
					]);
					const consumed = await kit.pool.query<{ amount: number }>(
						"select amount from customer_meter_credit_consumptions where customer_id = $1",
						[stripPrefix(customer.id)],
					);
					expect(consumed.rows.map((row) => Number(row.amount))).toEqual([7]);
					const balance = await kit.pool.query<{ available: number }>(
						"select available from customer_meter_credit_balances where customer_id = $1 and meter_id = $2",
						[stripPrefix(customer.id), stripPrefix(meter.id)],
					);
					expect(Number(balance.rows[0]?.available)).toBe(193);
					expect(await stateVersions(customer.id)).toEqual([1, 2]);
				}

				expect(await deadlocks()).toBe(deadlocksBefore);
			}, 120_000);
		});

		describe("subscription jobs", () => {
			const seedEndedTrial = async (cancelAtPeriodEnd: boolean) => {
				const seeded = await seedSubscription({ trialDays: 14 });
				expect(seeded.subscription.status).toBe(SubscriptionStatus.TRIALING);
				const trialStart = new Date(Date.now() - 14 * DAY_MS);
				const trialEnd = new Date(Date.now() - 60_000);
				await kit.pool.query(
					`update subscriptions
					 set trial_start = $2, trial_end = $3, current_period_start = $2,
					     current_period_end = $3, cancel_at_period_end = $4,
					     canceled_at = $5
					 where id = $1`,
					[
						seeded.key,
						trialStart,
						trialEnd,
						cancelAtPeriodEnd,
						cancelAtPeriodEnd ? new Date(Date.now() - 3 * DAY_MS) : null,
					],
				);
				return seeded;
			};

			const runTrialEnd = (subscriptionId: string) =>
				handleSubscriptionTrialEnd(
					context,
					job("trial-end-state", {
						type: "trial_end",
						data: { subscription_id: subscriptionId },
					}),
					kit.internalAdapter,
					queues,
					kit.adapter,
					DEFAULT_VERSION,
				);

			test("trial end writes one state_changed with subscription.updated", async () => {
				const { customer, subscription, key } = await seedEndedTrial(false);

				await runTrialEnd(subscription.id);

				expect(await subscriptionStatus(key)).toBe(SubscriptionStatus.ACTIVE);
				await expectOneStateEventWith(
					EventsEnum.SUBSCRIPTION_UPDATED,
					subscription.id,
					customer.id,
				);
			});

			test("a trial ending with cancel_at_period_end writes one state_changed with subscription.canceled", async () => {
				const { customer, subscription, key } = await seedEndedTrial(true);

				await runTrialEnd(subscription.id);

				expect(await subscriptionStatus(key)).toBe(SubscriptionStatus.CANCELED);
				await expectOneStateEventWith(
					EventsEnum.SUBSCRIPTION_CANCELED,
					subscription.id,
					customer.id,
				);
			});

			test("renewal moves current_period_end and emits", async () => {
				const { customer, subscription, key } = await seedSubscription();
				const periodStart = new Date(
					Math.floor((Date.now() - 40 * DAY_MS) / 1000) * 1000,
				);
				const periodEnd = new Date(
					Math.floor((Date.now() - 10 * DAY_MS) / 1000) * 1000,
				);
				await kit.pool.query(
					"update subscriptions set status = 'ACTIVE', current_period_start = $2, current_period_end = $3 where id = $1",
					[key, periodStart, periodEnd],
				);
				await kit.pool.query(
					"update invoices set period_start = $2, period_end = $3 where subscription_id = $1",
					[key, periodStart, periodEnd],
				);
				const renewal = () =>
					handleSubscriptionRenewal(
						context,
						job("renewal-state", {
							type: "renewal",
							data: {
								subscription_id: subscription.id,
								period_end: periodEnd.toISOString(),
							},
						}),
						kit.internalAdapter,
						queues,
						kit.adapter,
						DEFAULT_VERSION,
					);

				await renewal();

				const { rows } = await kit.pool.query<{
					current_period_start: Date;
					current_period_end: Date;
				}>(
					"select current_period_start, current_period_end from subscriptions where id = $1",
					[key],
				);
				expect(rows[0]?.current_period_start.getTime()).toBe(
					periodEnd.getTime(),
				);
				expect(rows[0]?.current_period_end.getTime()).toBeGreaterThan(
					periodEnd.getTime(),
				);
				const renewalTx = await txOfRow("subscriptions", key);
				expect(await stateCustomersInTx(renewalTx)).toEqual([customer.id]);
				const invoices = await kit.pool.query<{ id: string }>(
					"select id from invoices where subscription_id = $1 order by created_at desc limit 1",
					[key],
				);
				const renewalInvoiceId = invoices.rows[0]?.id;
				if (!renewalInvoiceId) throw new Error("renewal wrote no invoice");
				expect(
					await txOfEvent(EventsEnum.INVOICE_CREATED, renewalInvoiceId),
				).toBe(renewalTx);

				await renewal();

				expect(await stateVersions(customer.id)).toEqual([1]);
			});

			test("a cancel job writes one state_changed with subscription.canceled", async () => {
				const { customer, subscription, key } = await seedActiveSubscription();

				await handleSubscriptionCancel(
					context,
					job("cancel-state", {
						type: "cancel",
						data: {
							subscription_id: subscription.id,
							reason: "customer request",
							cancel_at_period_end: false,
						},
					}),
					kit.internalAdapter,
					queues,
					kit.adapter,
					DEFAULT_VERSION,
				);

				expect(await subscriptionStatus(key)).toBe(SubscriptionStatus.CANCELED);
				await expectOneStateEventWith(
					EventsEnum.SUBSCRIPTION_CANCELED,
					subscription.id,
					customer.id,
				);
			});

			test("pause and resume jobs each write one state_changed with their event", async () => {
				const { customer, subscription, key } = await seedActiveSubscription();

				await handleSubscriptionPause(
					context,
					job("pause-state", {
						type: "pause",
						data: { subscription_id: subscription.id },
					}),
					kit.internalAdapter,
					kit.adapter,
					DEFAULT_VERSION,
				);

				expect(await subscriptionStatus(key)).toBe(SubscriptionStatus.PAUSED);
				await expectOneStateEventWith(
					EventsEnum.SUBSCRIPTION_PAUSED,
					subscription.id,
					customer.id,
				);

				await kit.pool.query(
					"update subscriptions set resumes_at = $2 where id = $1",
					[key, new Date(Date.now() - 60_000)],
				);
				await handleSubscriptionResume(
					context,
					job("resume-state", {
						type: "resume",
						data: { subscription_id: subscription.id },
					}),
					kit.internalAdapter,
					queues,
					kit.adapter,
					DEFAULT_VERSION,
				);

				expect(await subscriptionStatus(key)).toBe(SubscriptionStatus.ACTIVE);
				await expectOneStateEventWith(
					EventsEnum.SUBSCRIPTION_RESUMED,
					subscription.id,
					customer.id,
				);
				expect(await stateVersions(customer.id)).toEqual([1, 2]);
			});
		});

		describe("payments and dunning", () => {
			test("a failed charge moving the subscription to PAST_DUE writes one state_changed with subscription.updated", async () => {
				const seeded = await seedChargedSubscription(SubscriptionStatus.ACTIVE);
				const intentId = await seedProcessingIntent(seeded);

				await paymentCallback(intentId, 1032);

				expect(await subscriptionStatus(seeded.key)).toBe(
					SubscriptionStatus.PAST_DUE,
				);
				await expectOneStateEventWith(
					EventsEnum.SUBSCRIPTION_UPDATED,
					seeded.subscription.id,
					seeded.customer.id,
				);
			});

			test("exhausted dunning moving the subscription to UNPAID writes one state_changed with subscription.updated", async () => {
				const seeded = await seedChargedSubscription(
					SubscriptionStatus.PAST_DUE,
				);
				await kit.pool.query(
					"update invoices set attempt_count = $2 where id = $1",
					[seeded.invoiceId, MAX_DUNNING_ATTEMPTS],
				);

				await handleSubscriptionDunning(
					context,
					job("dunning-state", {
						type: "dunning",
						data: {
							subscription_id: seeded.subscription.id,
							invoice_id: seeded.invoiceId,
							attempt: MAX_DUNNING_ATTEMPTS + 1,
							max_attempts: MAX_DUNNING_ATTEMPTS,
						},
					}),
					kit.internalAdapter,
					queues,
					kit.adapter,
					DEFAULT_VERSION,
				);

				expect(await subscriptionStatus(seeded.key)).toBe(
					SubscriptionStatus.UNPAID,
				);
				await expectOneStateEventWith(
					EventsEnum.SUBSCRIPTION_UPDATED,
					seeded.subscription.id,
					seeded.customer.id,
				);
			});

			test("paying the overdue invoice restores the subscription and writes one state_changed with subscription.updated", async () => {
				const seeded = await seedChargedSubscription(
					SubscriptionStatus.PAST_DUE,
				);
				const intentId = await seedProcessingIntent(seeded);

				await paymentCallback(intentId, 0);

				expect(await subscriptionStatus(seeded.key)).toBe(
					SubscriptionStatus.ACTIVE,
				);
				await expectOneStateEventWith(
					EventsEnum.SUBSCRIPTION_UPDATED,
					seeded.subscription.id,
					seeded.customer.id,
				);
			});

			test("a payment failure and a grant for one customer at the same time do not deadlock", async () => {
				const deadlocksBefore = await deadlocks();

				for (let iteration = 0; iteration < 10; iteration++) {
					const seeded = await seedChargedSubscription(
						SubscriptionStatus.ACTIVE,
					);
					const benefit = await kit.internalAdapter.createBenefit({
						type: BenefitType.CUSTOM,
						name: `Race benefit ${Date.now()}-${iteration}`,
						slug: `race-benefit-${Date.now()}-${iteration}`,
						properties: {},
					});
					await kit.internalAdapter.attachProductBenefit(
						seeded.product.id,
						benefit.id,
					);
					const intentId = await seedProcessingIntent(seeded);

					await Promise.all([
						paymentCallback(intentId, 1032),
						grantBenefitsForPurchase(context, {
							customerId: seeded.customer.id,
							productIds: [seeded.product.id],
							subscriptionId: seeded.subscription.id,
						}),
					]);

					expect(await subscriptionStatus(seeded.key)).toBe(
						SubscriptionStatus.PAST_DUE,
					);
					const grants = await kit.pool.query<{ status: string }>(
						"select status from benefit_grants where customer_id = $1",
						[stripPrefix(seeded.customer.id)],
					);
					expect(grants.rows.map((row) => row.status)).toEqual([
						BenefitGrantStatus.GRANTED,
					]);
					expect(await stateVersions(seeded.customer.id)).toEqual([1, 2]);
				}

				expect(await deadlocks()).toBe(deadlocksBefore);
			}, 120_000);
		});

		describe("paused subscriptions", () => {
			const seedMeteredBenefitSubscription = async () => {
				seq += 1;
				const key = `${Date.now()}_${seq}`;
				const meter = await kit.internalAdapter.createMeter(
					meterCreateSchema.parse({
						name: `Pause calls ${key}`,
						slug: `pause_calls_${key}`,
						event_name: `pause.calls.${key}`,
						aggregation: UsageAggregation.SUM,
						aggregation_property: "quantity",
						active: true,
					}),
				);
				const product = await kit.internalAdapter.createProduct(
					productCreateRequestSchema.parse({
						name: `Pause plan ${key}`,
						type: Product.SERVICE,
					}),
				);
				const price = await kit.internalAdapter.createPrice(
					priceCreateSchema.parse({
						product_id: product.id,
						meter_id: meter.id,
						unit_amount: 100,
						currency: Currency.KES,
						type: Price.METERED,
						pricing_model: Model.PER_UNIT,
						usage_aggregation: UsageAggregation.SUM,
						billing_interval: "MONTH",
						billing_interval_count: 1,
					}),
				);
				const customer = await kit.internalAdapter.createCustomer({
					email: `pause-benefits-${key}@example.com`,
					first_name: "Wambui",
					phone_number: `+2547${String(seq).padStart(8, "0")}`,
				});
				const subscription = await kit.internalAdapter.createSubscription({
					customer_id: customer.id,
					items: [{ price_id: price.id, quantity: 1 }],
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
					cancel_at_period_end: false,
				});
				const periodStart = new Date(Date.now() - 10 * DAY_MS);
				periodStart.setUTCMilliseconds(0);
				await kit.pool.query(
					`update subscriptions
					   set status = 'ACTIVE', current_period_start = $2, current_period_end = $3
					 where id = $1`,
					[
						stripPrefix(subscription.id),
						periodStart,
						new Date(Date.now() + 20 * DAY_MS),
					],
				);
				const benefit = await kit.internalAdapter.createBenefit({
					type: BenefitType.CUSTOM,
					name: `Pause benefit ${key}`,
					slug: `pause-benefit-${key}`,
					properties: {},
				});
				await kit.internalAdapter.attachProductBenefit(product.id, benefit.id);
				await grantBenefitsForPurchase(context, {
					customerId: customer.id,
					productIds: [product.id],
					subscriptionId: subscription.id,
				});
				const alert = await kit.internalAdapter.createUsageAlert(
					usageAlertCreateSchema.parse({
						customer_id: customer.id,
						meter_id: meter.id,
						limit: 100,
						stop_at_limit: true,
					}),
				);
				return {
					customer,
					subscription,
					alert,
					periodStartUnix: Math.floor(periodStart.getTime() / 1000),
				};
			};

			const grantedCount = async (customerId: string, subscriptionId: string) =>
				(
					await kit.internalAdapter.findGrantedBenefitGrantsForScope(
						customerId,
						subscriptionId,
					)
				).length;

			const alertPeriodStart = async (customerId: string, alertId: string) =>
				(await kit.internalAdapter.findUsageLimits(customerId)).find(
					(limit) => limit.usage_alert_id === alertId,
				)?.period_start;

			test("pausing revokes benefit grants and detaches usage alerts, resuming grants again", async () => {
				const { customer, subscription, alert, periodStartUnix } =
					await seedMeteredBenefitSubscription();
				expect(await grantedCount(customer.id, subscription.id)).toBe(1);
				expect(await alertPeriodStart(customer.id, alert.id)).toBe(
					periodStartUnix,
				);

				const paused = await invoke(pauseSubscriptionRoute, {
					method: "POST",
					params: { id: subscription.id },
					body: { pause_behavior: "KEEP_AS_DRAFT" },
				});

				expect(paused.status).toBe(200);
				expect(await grantedCount(customer.id, subscription.id)).toBe(0);
				expect(await alertPeriodStart(customer.id, alert.id)).not.toBe(
					periodStartUnix,
				);

				const resumed = await invoke(resumeSubscriptionRoute, {
					method: "POST",
					params: { id: subscription.id },
					body: { proration_behavior: "NONE" },
				});

				expect(resumed.status).toBe(200);
				expect(await grantedCount(customer.id, subscription.id)).toBe(1);
				expect(await alertPeriodStart(customer.id, alert.id)).toBe(
					periodStartUnix,
				);
			});

			test("a scheduled pause and resume revoke and grant again", async () => {
				const { customer, subscription } =
					await seedMeteredBenefitSubscription();

				await handleSubscriptionPause(
					context,
					job("pause-benefits", {
						type: "pause",
						data: { subscription_id: subscription.id },
					}),
					kit.internalAdapter,
					kit.adapter,
					DEFAULT_VERSION,
				);
				expect(await grantedCount(customer.id, subscription.id)).toBe(0);

				await kit.pool.query(
					"update subscriptions set resumes_at = $2 where id = $1",
					[stripPrefix(subscription.id), new Date(Date.now() - 1000)],
				);
				await handleSubscriptionResume(
					context,
					job("resume-benefits", {
						type: "resume",
						data: { subscription_id: subscription.id },
					}),
					kit.internalAdapter,
					queues,
					kit.adapter,
					DEFAULT_VERSION,
				);
				expect(await grantedCount(customer.id, subscription.id)).toBe(1);
			});

			test("an entitlement override on a paused subscription is refused", async () => {
				const { subscription } = await seedMeteredBenefitSubscription();
				await invoke(pauseSubscriptionRoute, {
					method: "POST",
					params: { id: subscription.id },
					body: { pause_behavior: "KEEP_AS_DRAFT" },
				});

				await expect(
					invoke(setEntitlementOverrideRoute, {
						method: "PUT",
						params: { id: subscription.id },
						body: { key: "seats", limit: 5 },
					}),
				).rejects.toMatchObject({
					cause: {
						errorCode: "ENTITLEMENT_OVERRIDE_SUBSCRIPTION_NOT_LIVE",
						statusCode: 409,
					},
				});
			});

			const seedCreditsSubscriptionWithEndedPeriod = async () => {
				seq += 1;
				const key = `${Date.now()}_${seq}`;
				const externalId = `ext-pause-${key}`;
				const meter = await kit.internalAdapter.createMeter(
					meterCreateSchema.parse({
						name: `Pause credit calls ${key}`,
						slug: `pause_credit_calls_${key}`,
						event_name: `pause.credit.calls.${key}`,
						aggregation: UsageAggregation.SUM,
						aggregation_property: "quantity",
						active: true,
					}),
				);
				const product = await kit.internalAdapter.createProduct(
					productCreateRequestSchema.parse({
						name: `Pause credit plan ${key}`,
						type: Product.SERVICE,
					}),
				);
				const price = await kit.internalAdapter.createPrice(
					priceCreateSchema.parse({
						product_id: product.id,
						meter_id: meter.id,
						unit_amount: 100,
						currency: Currency.KES,
						type: Price.METERED,
						pricing_model: Model.PER_UNIT,
						usage_aggregation: UsageAggregation.SUM,
						billing_interval: "MONTH",
						billing_interval_count: 1,
					}),
				);
				const customer = await kit.internalAdapter.createCustomer({
					email: `pause-credits-${key}@example.com`,
					first_name: "Wambui",
					phone_number: `+2547${String(seq).padStart(8, "0")}`,
					external_id: externalId,
				});
				const subscription = await kit.internalAdapter.createSubscription({
					customer_id: customer.id,
					items: [{ price_id: price.id, quantity: 1 }],
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
					cancel_at_period_end: false,
				});
				await kit.pool.query(
					`update subscriptions
					   set status = 'ACTIVE', current_period_start = $2, current_period_end = $3
					 where id = $1`,
					[
						stripPrefix(subscription.id),
						new Date(Date.now() - 40 * DAY_MS),
						new Date(Date.now() - 10 * DAY_MS),
					],
				);
				await kit.internalAdapter.createUsageEvent({
					external_customer_id: externalId,
					event_name: meter.event_name,
					properties: { quantity: 7 },
					idempotency_key: `usage-${key}`,
					timestamp: new Date(Date.now() - 20 * DAY_MS),
				});
				const benefit = await kit.internalAdapter.createBenefit({
					type: BenefitType.CREDITS,
					name: `Pause credits ${key}`,
					slug: `pause-credits-${key}`,
					properties: { meter_slug: meter.slug, units: 100 },
				});
				await kit.internalAdapter.attachProductBenefit(product.id, benefit.id);
				await grantBenefitsForPurchase(context, {
					customerId: customer.id,
					productIds: [product.id],
					subscriptionId: subscription.id,
				});
				return { customer, subscription };
			};

			const consumedUnits = async (customerId: string) => {
				const { rows } = await kit.pool.query<{ amount: number }>(
					"select amount from customer_meter_credit_consumptions where customer_id = $1",
					[stripPrefix(customerId)],
				);
				return rows.map((row) => Number(row.amount));
			};

			test("a paused subscription keeps its credits so the renewal invoice at resume spends them", async () => {
				const { customer, subscription } =
					await seedCreditsSubscriptionWithEndedPeriod();
				expect(await grantedCount(customer.id, subscription.id)).toBe(1);

				await invoke(pauseSubscriptionRoute, {
					method: "POST",
					params: { id: subscription.id },
					body: { pause_behavior: "KEEP_AS_DRAFT" },
				});
				expect(await grantedCount(customer.id, subscription.id)).toBe(1);

				const resumed = await invoke(resumeSubscriptionRoute, {
					method: "POST",
					params: { id: subscription.id },
					body: { proration_behavior: "NONE" },
				});

				expect(resumed.status).toBe(200);
				expect(await consumedUnits(customer.id)).toEqual([7]);
			});

			test("a paused subscription keeps its credits so the final invoice at cancel spends them", async () => {
				const { customer, subscription } =
					await seedCreditsSubscriptionWithEndedPeriod();
				await invoke(pauseSubscriptionRoute, {
					method: "POST",
					params: { id: subscription.id },
					body: { pause_behavior: "KEEP_AS_DRAFT" },
				});

				const canceled = await invoke(cancelSubscriptionRoute, {
					method: "POST",
					params: { id: subscription.id },
					body: { cancel_at_period_end: false, prorate: false },
				});

				expect(canceled.status).toBe(200);
				expect(await consumedUnits(customer.id)).toEqual([7]);
			});
		});

		describe("fulfillment sweep", () => {
			const seedFulfillment = async (options: {
				grantStatus: "GRANTED" | "REVOKED";
				status: BenefitFulfillmentStatus;
				attempts: number;
			}) => {
				const { customer } = await seedPlan();
				const benefit = await kit.internalAdapter.createBenefit({
					type: BenefitType.CUSTOM,
					name: `Sweep benefit ${Date.now()}-${seq}`,
					slug: `sweep-benefit-${Date.now()}-${seq}`,
					properties: {},
				});
				const grant = await kit.internalAdapter.createBenefitGrant({
					benefit_id: benefit.id,
					customer_id: customer.id,
					properties: {},
				});
				await kit.internalAdapter.updateBenefitGrantStatusIfCurrent(
					grant.id,
					[BenefitGrantStatus.PENDING],
					{ status: BenefitGrantStatus.GRANTED, granted_at: new Date() },
				);
				if (options.grantStatus === "REVOKED") {
					await kit.pool.query(
						"update benefit_grants set status = 'REVOKED', revoked_at = now() where id = $1",
						[stripPrefix(grant.id)],
					);
				}
				const fulfillment = await kit.internalAdapter.createBenefitFulfillment({
					benefit_grant_id: grant.id,
					provider: "DISCORD",
				});
				await kit.pool.query(
					`update benefit_fulfillments
					   set status = $2, attempts = $3, updated_at = now() - interval '1 hour'
					 where id = $1`,
					[stripPrefix(fulfillment.id), options.status, options.attempts],
				);
				return { customer, fulfillmentId: fulfillment.id };
			};

			const runSweep = () =>
				handleBenefitFulfillmentSweep(
					context,
					kit.internalAdapter,
					queues,
					kit.adapter,
					DEFAULT_VERSION,
				);

			const fulfillmentStatus = async (id: string) => {
				const { rows } = await kit.pool.query<{ status: string }>(
					"select status from benefit_fulfillments where id = $1",
					[stripPrefix(id)],
				);
				return rows[0]?.status;
			};

			test("sweep marking a fulfillment FAILED emits", async () => {
				const { customer, fulfillmentId } = await seedFulfillment({
					grantStatus: "GRANTED",
					status: BenefitFulfillmentStatus.PENDING,
					attempts: 10,
				});

				const result = await runSweep();

				expect(result.failed).toBe(1);
				expect(await fulfillmentStatus(fulfillmentId)).toBe(
					BenefitFulfillmentStatus.FAILED,
				);
				const sweepTx = await txOfRow("benefit_fulfillments", fulfillmentId);
				expect(
					await txOfEvent(EventsEnum.BENEFIT_FULFILLMENT_FAILED, fulfillmentId),
				).toBe(sweepTx);
				expect(await stateCustomersInTx(sweepTx)).toEqual([customer.id]);
			});

			test("sweep failing the fulfillment of a revoked grant emits", async () => {
				const { customer, fulfillmentId } = await seedFulfillment({
					grantStatus: "REVOKED",
					status: BenefitFulfillmentStatus.PENDING,
					attempts: 1,
				});

				await runSweep();

				expect(await fulfillmentStatus(fulfillmentId)).toBe(
					BenefitFulfillmentStatus.FAILED,
				);
				expect(
					await stateCustomersInTx(
						await txOfRow("benefit_fulfillments", fulfillmentId),
					),
				).toEqual([customer.id]);
			});

			test("sweep resetting a FAILED fulfillment to PENDING emits", async () => {
				const { customer, fulfillmentId } = await seedFulfillment({
					grantStatus: "GRANTED",
					status: BenefitFulfillmentStatus.FAILED,
					attempts: 2,
				});

				const result = await runSweep();

				expect(result.retried).toBe(1);
				expect(await fulfillmentStatus(fulfillmentId)).toBe(
					BenefitFulfillmentStatus.PENDING,
				);
				expect(
					await stateCustomersInTx(
						await txOfRow("benefit_fulfillments", fulfillmentId),
					),
				).toEqual([customer.id]);
			});
		});
	},
);
