import { EndpointError } from "@senly/errors";
import {
	BenefitGrantStatus,
	BenefitType,
	CollectionMethod,
	Currency,
	PauseBehavior,
	Price,
	Product,
	UsageAggregation,
} from "@senly/shared";
import type { Job } from "bullmq";
import { drizzle } from "drizzle-orm/node-postgres";
import { Kysely, PostgresDialect } from "kysely";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	markUncollectible,
	voidInvoice,
} from "@/core/api/routes/invoices/index";
import {
	cancelSubscription,
	pauseSubscription,
	resumeSubscription,
} from "@/core/api/routes/subscriptions/index";
import { grantBenefitsForPurchase } from "@/core/benefits/grant-service";
import { runWithTransaction } from "@/core/context";
import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { kyselyAdapter } from "@/core/db/adapters/kysely-adapter/kysely-adapter";
import { stripPrefix } from "@/core/db/utils";
import * as schema from "@/core/generated/drizzle/pg/schema";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import { paymentCapturedPosting } from "@/core/ledger/postings";
import { handleSubscriptionRenewal } from "@/core/queue/workers/subscriptions";
import {
	meterCreateSchema,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
import type {
	InternalAdapter,
	PaymentContext,
	PaymentRequestContext,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import type {
	InternalQueues,
	SubscriptionJobData,
} from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { KES_MPESA } from "@/test-support/ledger-network";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { JsonObject } from "@/test-support/test-clock-harness";

const skip = integrationUnavailableReason();
const options = partialFake<SenlyOptions>({ version: "2026-11-26" });
const DAY_MS = 24 * 60 * 60 * 1000;

const refusal = {
	errorCode: "DATABASE_TRANSACTIONS_REQUIRED",
	statusCode: 500,
	context: { missing: "adapter_transactions" },
};

describe.skipIf(skip !== null)(
	"database transaction support (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let noTransactions: DBAdapter<SenlyOptions>;
		let noTransactionsInternal: InternalAdapter;

		beforeAll(async () => {
			kit = await createTestDatabase();
			// SAFETY: kyselyAdapter's factory returns the DBAdapter its options describe.
			noTransactions = kyselyAdapter(
				new Kysely({ dialect: new PostgresDialect({ pool: kit.pool }) }),
				{ transaction: false },
			)(options) as DBAdapter<SenlyOptions>;
			noTransactionsInternal = createInternalAdapter(noTransactions);
		}, 180_000);

		afterAll(async () => {
			await kit?.teardown();
		}, 60_000);

		beforeEach(async () => {
			await kit.reset();
		});

		const seedCustomer = (internalAdapter: InternalAdapter, n: number) =>
			internalAdapter.createCustomer({
				email: `wanjiru-${n}@example.com`,
				first_name: "Wanjiru",
				phone_number: `+2547${String(n).padStart(8, "0")}`,
				external_id: `ext-${n}`,
			});

		describe("an adapter configured with transaction: false", () => {
			test("updates a customer", async () => {
				const customer = await seedCustomer(kit.internalAdapter, 1);

				const updated = await noTransactionsInternal.updateCustomer(
					customer.id,
					{ first_name: "Njeri" },
				);

				expect(updated.first_name).toBe("Njeri");
				expect(
					(await kit.internalAdapter.findCustomerById(customer.id))?.first_name,
				).toBe("Njeri");
			});

			test("refuses a meter credit grant and writes no credit", async () => {
				const customer = await seedCustomer(kit.internalAdapter, 1);
				const meter = await kit.internalAdapter.createMeter(
					meterCreateSchema.parse({
						name: "SMS sent",
						slug: "sms_sent",
						event_name: "sms.sent",
						aggregation: UsageAggregation.COUNT,
						active: true,
					}),
				);

				await expect(
					noTransactionsInternal.insertCustomerMeterCredit({
						customer_id: customer.id,
						meter_id: meter.id,
						amount: 100,
					}),
				).rejects.toMatchObject(refusal);
				expect(
					await kit.adapter.count({ model: "customer_meter_credits" }),
				).toBe(0);
				expect(
					await kit.adapter.count({ model: "customer_meter_credit_balances" }),
				).toBe(0);
			});

			test("refuses a payment ledger posting and writes no ledger entry", async () => {
				await expect(
					postLedgerGroup(
						noTransactions,
						paymentCapturedPosting({
							...KES_MPESA,
							amount: 1_000,
							sourceId: "pi_r11",
						}),
					),
				).rejects.toMatchObject(refusal);
				expect(await kit.adapter.count({ model: "ledger_entries" })).toBe(0);
			});

			test("refuses a payment attempt and writes no attempt", async () => {
				const customer = await seedCustomer(kit.internalAdapter, 1);
				const intentId = "019a0000-0000-7000-8000-000000000001";
				await kit.pool.query(
					"insert into payment_intents (currency, id, customer_id, amount) values ('KES', $1, $2, 150000)",
					[intentId, customer.id.replace(/^cus_/, "")],
				);

				await expect(
					noTransactionsInternal.createPaymentAttempt({
						payment_intent_id: `pi_${intentId}`,
						provider: "DARAJA",
						network: "mpesa",
						account: "174379",
						flow: "PUSH_PROMPT",
						amount: 150_000,
						currency: "KES",
						asset_id: "KES",
						asset_symbol: "KES",
						asset_decimals: 2,
						asset_unit: "KES",
						asset_amount: 150_000n,
					}),
				).rejects.toMatchObject(refusal);
				expect(await kit.adapter.count({ model: "payment_attempts" })).toBe(0);
				expect(
					(
						await kit.pool.query(
							"select latest_attempt_id from payment_intents where id = $1",
							[intentId],
						)
					).rows,
				).toEqual([{ latest_attempt_id: null }]);
			});
		});

		describe("a Drizzle client without transaction support", () => {
			let adapter: DBAdapter<SenlyOptions>;
			let internalAdapter: InternalAdapter;
			let context: PaymentContext;
			const queued: string[] = [];
			const queue = {
				add: async (name: string) => {
					queued.push(name);
					return { id: `job_${queued.length}` };
				},
			};
			const queues = partialFake<InternalQueues>({
				payment: queue,
				invoice: queue,
				subscription: queue,
				email: queue,
			});

			beforeAll(() => {
				const db = drizzle(kit.pool, { schema });
				const withoutTransactions: typeof db = Object.create(db, {
					transaction: { value: undefined },
				});
				// SAFETY: drizzleAdapter's factory returns the DBAdapter its options describe.
				adapter = drizzleAdapter(withoutTransactions, {
					provider: "pg",
					schema,
				})(options) as DBAdapter<SenlyOptions>;
				internalAdapter = createInternalAdapter(adapter);
				context = partialFake<PaymentRequestContext>({
					options: { version: DEFAULT_VERSION },
					version: DEFAULT_VERSION,
					appName: "test",
					baseURL: "https://merchant.example.com",
					tunnelURL: "",
					adapter,
					internalAdapter,
					internalQueues: queues,
					runtimeEvents: { emit: <T>(value: T) => value },
					requestId: "no-transactions",
					plugins: [],
					pluginEvents: {},
					logger: {
						info: () => {},
						warn: () => {},
						error: () => {},
					},
				});
			});

			const seedDueSubscription = async () => {
				const customer = await seedCustomer(kit.internalAdapter, 3);
				const product = await kit.internalAdapter.createProduct(
					productCreateRequestSchema.parse({
						name: "Fibre 20 Mbps",
						type: Product.SERVICE,
					}),
				);
				const price = await kit.internalAdapter.createPrice(
					priceCreateSchema.parse({
						product_id: product.id,
						unit_amount: 25_000,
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
				const key = stripPrefix(subscription.id);
				const periodEnd = new Date(
					Math.floor((Date.now() - 10 * DAY_MS) / 1000) * 1000,
				);
				await kit.pool.query(
					"update subscriptions set status = 'ACTIVE', current_period_start = $2, current_period_end = $3 where id = $1",
					[key, new Date(periodEnd.getTime() - 30 * DAY_MS), periodEnd],
				);
				return { subscriptionId: subscription.id, key, periodEnd };
			};

			const subscriptionState = async (key: string) => {
				const [subscription, invoices] = await Promise.all([
					kit.pool.query<{ current_period_end: Date }>(
						"select current_period_end from subscriptions where id = $1",
						[key],
					),
					kit.pool.query<{ n: number }>(
						"select count(*)::int as n from invoices where subscription_id = $1",
						[key],
					),
				]);
				return {
					periodEnd: subscription.rows[0]?.current_period_end.getTime(),
					invoices: invoices.rows[0]?.n,
				};
			};

			test("refuses a subscription renewal before it moves the period or writes an invoice", async () => {
				const { subscriptionId, key, periodEnd } = await seedDueSubscription();
				const before = await subscriptionState(key);

				await expect(
					handleSubscriptionRenewal(
						context,
						partialFake<Job<SubscriptionJobData>>({
							id: "renewal-without-transactions",
							data: {
								type: "renewal",
								data: {
									subscription_id: subscriptionId,
									period_end: periodEnd.toISOString(),
								},
							},
						}),
						internalAdapter,
						queues,
						adapter,
						DEFAULT_VERSION,
					),
				).rejects.toMatchObject(refusal);

				expect(await subscriptionState(key)).toEqual(before);
				expect(before.periodEnd).toBe(periodEnd.getTime());
				expect(queued).toEqual([]);
			});

			const statusOf = async (key: string) =>
				(
					await kit.pool.query<{ status: string }>(
						"select status from subscriptions where id = $1",
						[key],
					)
				).rows[0]?.status;

			test("refuses an immediate cancel that bills the final period, before any write", async () => {
				const { subscriptionId, key } = await seedDueSubscription();
				const before = await subscriptionState(key);

				await expect(
					internalAdapter.cancelSubscription(subscriptionId),
				).rejects.toMatchObject(refusal);

				expect(await statusOf(key)).toBe("ACTIVE");
				expect(await subscriptionState(key)).toEqual(before);
			});

			test("refuses a resume that restarts the period, before any write", async () => {
				const { subscriptionId, key } = await seedDueSubscription();
				await kit.pool.query(
					"update subscriptions set status = 'PAUSED', paused_at = now() where id = $1",
					[key],
				);
				const before = await subscriptionState(key);

				await expect(
					internalAdapter.resumeSubscription(subscriptionId),
				).rejects.toMatchObject(refusal);

				expect(await statusOf(key)).toBe("PAUSED");
				expect(await subscriptionState(key)).toEqual(before);
			});

			test("fails a credits grant before marking it granted, and still grants a license key", async () => {
				const customer = await seedCustomer(kit.internalAdapter, 4);
				const meter = await kit.internalAdapter.createMeter(
					meterCreateSchema.parse({
						name: "API calls",
						slug: "api_calls",
						event_name: "api.call",
						aggregation: UsageAggregation.COUNT,
						active: true,
					}),
				);
				const credits = await kit.internalAdapter.createBenefit({
					type: BenefitType.CREDITS,
					name: "1,000 API calls",
					slug: "api-calls-1000",
					properties: { meter_slug: meter.slug, units: 1_000 },
				});
				const license = await kit.internalAdapter.createBenefit({
					type: BenefitType.LICENSE_KEYS,
					name: "Desktop licence",
					slug: "desktop-licence",
					properties: {},
				});

				await grantBenefitsForPurchase(context, {
					customerId: customer.id,
					benefitIds: [credits.id, license.id],
				});

				const { rows } = await kit.pool.query<{
					type: string;
					status: string;
					error: string | null;
				}>(
					`select b.type, g.status, g.error from benefit_grants g
					 join benefits b on b.id = g.benefit_id where g.customer_id = $1`,
					[stripPrefix(customer.id)],
				);
				expect(
					Object.fromEntries(rows.map((row) => [row.type, row.status])),
				).toEqual({
					[BenefitType.CREDITS]: BenefitGrantStatus.FAILED,
					[BenefitType.LICENSE_KEYS]: BenefitGrantStatus.GRANTED,
				});
				expect(
					rows.find((row) => row.type === BenefitType.CREDITS)?.error,
				).toMatch(/need database transactions/);
				expect(
					await kit.adapter.count({ model: "customer_meter_credits" }),
				).toBe(0);
			});

			const passthrough = createPaymentMiddleware(async () => ({}));
			const rateLimiters = partialFake<RateLimiters>({
				read: passthrough,
				create: passthrough,
				update: passthrough,
				delete: passthrough,
			});

			const callRoute = async (
				endpoint: DirectEndpoint,
				id: string,
				body: JsonObject,
			) => {
				try {
					await endpoint({
						method: "POST",
						params: { id },
						body,
						context,
						request: new Request("https://merchant.example.com", {
							method: "POST",
							headers: { "idempotency-key": crypto.randomUUID() },
						}),
						asResponse: true,
					});
					return null;
				} catch (error) {
					return error instanceof EndpointError ? error.cause : error;
				}
			};

			test.each([
				["void", voidInvoice],
				["mark-uncollectible", markUncollectible],
			])(
				"refuses %s on an open invoice and leaves it open",
				async (_, route) => {
					const customer = await seedCustomer(kit.internalAdapter, 5);
					const draft = await kit.internalAdapter.createInvoice({
						currency: "KES",
						customer_id: customer.id,
						collection_method: CollectionMethod.SEND_INVOICE,
						days_until_due: 7,
					});
					await kit.internalAdapter.createInvoiceItem({
						invoice_id: draft.id,
						description: "Site survey",
						quantity: 1,
						unit_amount: 30_000,
						currency: Currency.KES,
					});
					await kit.internalAdapter.finalizeInvoice(stripPrefix(draft.id));

					const thrown = await callRoute(
						// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
						route(rateLimiters) as DirectEndpoint,
						draft.id,
						{},
					);

					expect(thrown).toMatchObject(refusal);
					const { rows } = await kit.pool.query<{ status: string }>(
						"select status from invoices where id = $1",
						[stripPrefix(draft.id)],
					);
					expect(rows[0]?.status).toBe("OPEN");
				},
			);

			const seedWithOpenInvoice = async (status: "INCOMPLETE" | "ACTIVE") => {
				const { subscriptionId, key } = await seedDueSubscription();
				const periodStart = new Date(Date.now() - 5 * DAY_MS);
				await kit.pool.query(
					"update subscriptions set status = $2, current_period_start = $3, current_period_end = $4 where id = $1",
					[
						key,
						status,
						periodStart,
						new Date(periodStart.getTime() + 30 * DAY_MS),
					],
				);
				await kit.pool.query(
					"update invoices set status = 'OPEN' where subscription_id = $1",
					[key],
				);
				return { subscriptionId, key };
			};

			const snapshot = async (key: string) => {
				const [subscription, customer, invoices] = await Promise.all([
					kit.pool.query<{ status: string; paused_at: Date | null }>(
						"select status, paused_at from subscriptions where id = $1",
						[key],
					),
					kit.pool.query<{ state_version: number }>(
						"select c.state_version from customers c join subscriptions s on s.customer_id = c.id where s.id = $1",
						[key],
					),
					kit.pool.query<{ id: string; status: string }>(
						"select id, status from invoices where subscription_id = $1 order by id",
						[key],
					),
				]);
				return {
					subscription: subscription.rows[0],
					stateVersion: customer.rows[0]?.state_version,
					invoices: invoices.rows,
				};
			};

			test.each([
				[
					"an immediate cancel of an incomplete subscription",
					"INCOMPLETE" as const,
					cancelSubscription,
					{ cancel_at_period_end: false, prorate: false },
				],
				[
					"a pause that voids open invoices",
					"ACTIVE" as const,
					pauseSubscription,
					{ pause_behavior: PauseBehavior.VOID },
				],
				[
					"a pause that marks open invoices uncollectible",
					"ACTIVE" as const,
					pauseSubscription,
					{ pause_behavior: PauseBehavior.MARK_UNCOLLECTIBLE },
				],
			])("refuses %s before any write", async (_, status, route, body) => {
				const { subscriptionId, key } = await seedWithOpenInvoice(status);
				const before = await snapshot(key);
				expect(before.invoices.map((invoice) => invoice.status)).toContain(
					"OPEN",
				);

				const thrown = await callRoute(
					// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
					route(rateLimiters) as DirectEndpoint,
					subscriptionId,
					body,
				);

				expect(thrown).toMatchObject(refusal);
				expect(await snapshot(key)).toEqual(before);
			});

			test("refuses a resume that restarts the period before it bumps the customer state", async () => {
				const { subscriptionId, key } = await seedDueSubscription();
				await kit.pool.query(
					"update subscriptions set status = 'PAUSED', paused_at = now() where id = $1",
					[key],
				);
				const before = await snapshot(key);

				const thrown = await callRoute(
					// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
					resumeSubscription(rateLimiters) as DirectEndpoint,
					subscriptionId,
					{},
				);

				expect(thrown).toMatchObject(refusal);
				expect(await snapshot(key)).toEqual(before);
			});

			test("cancels a trialing subscription immediately", async () => {
				const { subscriptionId, key } = await seedDueSubscription();
				const trialStart = new Date(Date.now() - 5 * DAY_MS);
				const trialEnd = new Date(trialStart.getTime() + 14 * DAY_MS);
				await kit.pool.query(
					"update subscriptions set status = 'TRIALING', trial_start = $2, trial_end = $3, current_period_start = $2, current_period_end = $3 where id = $1",
					[key, trialStart, trialEnd],
				);
				const before = await snapshot(key);

				const thrown = await callRoute(
					// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
					cancelSubscription(rateLimiters) as DirectEndpoint,
					subscriptionId,
					{ cancel_at_period_end: false, prorate: false },
				);

				expect(thrown).toBeNull();
				const after = await snapshot(key);
				expect(after.subscription?.status).toBe("CANCELED");
				expect(after.invoices).toEqual(before.invoices);
			});
		});

		test("concurrent transactions never see each other's uncommitted rows", async () => {
			const inserted = Promise.withResolvers<string>();
			const looked = Promise.withResolvers<void>();

			const [writer, reader] = await Promise.all([
				runWithTransaction(kit.adapter, async () => {
					let customer: Awaited<ReturnType<typeof seedCustomer>>;
					try {
						customer = await seedCustomer(kit.internalAdapter, 2);
					} catch (error) {
						inserted.reject(error);
						throw error;
					}
					inserted.resolve(customer.id);
					await looked.promise;
					return customer.id;
				}),
				runWithTransaction(kit.adapter, async () => {
					try {
						return await kit.internalAdapter.findCustomerById(
							await inserted.promise,
						);
					} finally {
						looked.resolve();
					}
				}),
			]);

			expect(reader).toBeNull();
			expect(await kit.internalAdapter.findCustomerById(writer)).not.toBeNull();
		}, 60_000);
	},
);
