import {
	AuditActor,
	CollectionMethod,
	Currency,
	Price,
	Product,
	ProrationBehavior,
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

import { startSubscriptionProrationAutoCharge } from "@/core/api/routes/subscriptions/index";
import { runWithTransaction } from "@/core/context/transaction";
import { stripPrefix } from "@/core/db/utils";
import { finalizeSubscriptionDraftsInTransaction } from "@/core/invoices/finalize-invoice";
import { createQueues } from "@/core/queue/queues/queue.config";
import { handleSubscriptionRenewal } from "@/core/queue/workers/subscriptions";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import { SUBSCRIPTION_PRORATION_UPDATE_PURPOSE } from "@/core/subscriptions/proration";
import type { PaymentContext } from "@/core/types/context";
import type {
	InternalQueues,
	SubscriptionJobData,
} from "@/core/types/queues.interface";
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
const DAY_MS = 24 * 60 * 60 * 1000;

describe.skipIf(skip !== null)(
	"subscription proration across upgrades, downgrades and cancels (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let context: PaymentContext;

		beforeAll(async () => {
			const registry = createTestPaymentRegistry();
			kit = await createTestDatabase(undefined, () => registry);
			redis = await createTestRedis();
			queues = createQueues({
				connection: redis.connection,
				prefix: `test-proration-${Math.trunc(process.hrtime()[1]).toString(36)}`,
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
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				paymentRegistry: registry,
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
		const next = () => {
			seq += 1;
			return String(seq);
		};
		const wholeSeconds = (ms: number) => new Date(Math.floor(ms / 1000) * 1000);

		const seedProduct = (tax?: number) =>
			kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Plan ${next()}`,
					type: Product.SERVICE,
					tax,
				}),
			);

		const seedPrice = async (unitAmount: number, productId?: string) =>
			kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: productId ?? (await seedProduct()).id,
					unit_amount: unitAmount,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);

		const seedCustomer = () => {
			const key = next();
			return kit.internalAdapter.createCustomer({
				email: `proration-${key}@example.com`,
				first_name: "Achieng",
				phone_number: `+2547${key.padStart(8, "0")}`,
			});
		};

		const subscribeChargeAutomatically = async (priceId: string) => {
			const customer = await seedCustomer();
			const method = await kit.internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				payer: {
					type: "phone",
					value: customer.phone_number ?? "+254700000000",
				},
				provider: "daraja",
			});
			return kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: priceId, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				payment_method_id: method.id,
				cancel_at_period_end: false,
			});
		};

		const subscribeSendInvoice = async (priceId: string) => {
			const customer = await seedCustomer();
			return kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: priceId, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
		};

		const setPeriod = async (
			subscriptionId: string,
			start: Date,
			end: Date,
		) => {
			await kit.pool.query(
				"update subscriptions set current_period_start = $2, current_period_end = $3, billing_cycle_anchor = $2 where id = $1",
				[stripPrefix(subscriptionId), start, end],
			);
			await kit.pool.query(
				"update invoices set period_start = $2, period_end = $3 where subscription_id = $1",
				[stripPrefix(subscriptionId), start, end],
			);
		};

		const midPeriod = (subscriptionId: string) =>
			setPeriod(
				subscriptionId,
				wholeSeconds(Date.now() - 15 * DAY_MS),
				wholeSeconds(Date.now() + 15 * DAY_MS),
			);

		const markInvoicesPaid = (subscriptionId: string) =>
			kit.pool.query(
				"update invoices set status = 'PAID', amount_paid = total, amount_due = 0, paid_at = now(), finalized_at = coalesce(finalized_at, now()), number = coalesce(number, 'T' || substr(replace(id::text, '-', ''), 1, 19)) where subscription_id = $1",
				[stripPrefix(subscriptionId)],
			);

		const invoicesOf = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<{
				id: string;
				status: string;
				subtotal: number;
				tax: number;
				total: number;
				amount_due: number;
			}>(
				`select id, status, subtotal::int, tax::int, total::int, amount_due::int
				 from invoices where subscription_id = $1 order by created_at, id`,
				[stripPrefix(subscriptionId)],
			);
			return rows;
		};

		const intentStatusesOf = async (invoiceId: string) => {
			const { rows } = await kit.pool.query<{ status: string }>(
				"select status from payment_intents where invoice_id = $1 order by created_at",
				[invoiceId],
			);
			return rows.map((row) => row.status);
		};

		const linesOf = async (invoiceId: string) => {
			const { rows } = await kit.pool.query<{
				amount: number;
				tax_amount: number;
			}>(
				"select amount::int, tax_amount::int from invoice_line_items where invoice_id = $1 order by amount desc",
				[invoiceId],
			);
			return rows;
		};

		const pendingProration = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<{
				pending_proration_adjustment: number;
				pending_proration_tax: number;
			}>(
				"select pending_proration_adjustment::int as pending_proration_adjustment, pending_proration_tax::int as pending_proration_tax from subscriptions where id = $1",
				[stripPrefix(subscriptionId)],
			);
			return rows[0]!;
		};

		const expectTotalsMatchLines = async (invoiceId: string) => {
			const { rows } = await kit.pool.query<{
				subtotal: number;
				tax: number;
				total: number;
				line_net: number;
				line_tax: number;
			}>(
				`select i.subtotal::int, i.tax::int, i.total::int,
				        (select sum(amount)::int from invoice_line_items where invoice_id = i.id) as line_net,
				        (select sum(tax_amount)::int from invoice_line_items where invoice_id = i.id) as line_tax
				 from invoices i where i.id = $1`,
				[invoiceId],
			);
			const row = rows[0]!;
			expect(row.subtotal).toBe(row.line_net);
			expect(row.tax).toBe(row.line_tax);
			expect(row.total).toBe(row.subtotal + row.tax);
		};

		const queuedAttemptSends = async () =>
			(
				await queues.payment.getJobs(["waiting", "delayed", "prioritized"])
			).filter((job) => job.name === "payment:attempt_send");

		describe("ALWAYS_INVOICE upgrades on a charge-automatically subscription", () => {
			const purposes = new Set([SUBSCRIPTION_PRORATION_UPDATE_PURPOSE]);

			const activeAfterTwoUpgrades = async () => {
				const base = await seedPrice(10_000);
				const mid = await seedPrice(20_000);
				const top = await seedPrice(30_000);
				const subscription = await subscribeChargeAutomatically(base.id);
				await kit.pool.query(
					"update payment_intents set status = 'SUCCEEDED', completed_at = now() where subscription_id = $1",
					[stripPrefix(subscription.id)],
				);
				await kit.pool.query(
					"update subscriptions set status = 'ACTIVE' where id = $1",
					[stripPrefix(subscription.id)],
				);
				await markInvoicesPaid(subscription.id);
				await midPeriod(subscription.id);
				for (const price of [mid, top]) {
					await runWithTransaction(kit.adapter, async () => {
						await kit.internalAdapter.updateSubscription(subscription.id, {
							items: [{ price_id: price.id, quantity: 1 }],
							proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
						});
						await finalizeSubscriptionDraftsInTransaction(
							kit.internalAdapter,
							subscription.id,
							SUBSCRIPTION_PRORATION_UPDATE_PURPOSE,
							{
								apiVersion: DEFAULT_VERSION,
								requestId: "proration-lifecycle-test",
								audit: { actor_type: AuditActor.API },
							},
						);
					});
				}
				return subscription;
			};

			test("two upgrades leave both invoices awaiting customer confirmation", async () => {
				const subscription = await activeAfterTwoUpgrades();
				const routeCtx = partialFake<
					Parameters<typeof startSubscriptionProrationAutoCharge>[0]
				>({ context });

				await startSubscriptionProrationAutoCharge(
					routeCtx,
					subscription.id,
					purposes,
				);
				await startSubscriptionProrationAutoCharge(
					routeCtx,
					subscription.id,
					purposes,
				);

				const prorations = (await invoicesOf(subscription.id)).filter(
					(invoice) => invoice.status === "OPEN",
				);
				expect(prorations).toHaveLength(2);
				expect(
					await Promise.all(
						prorations.map((invoice) => intentStatusesOf(invoice.id)),
					),
				).toEqual([["REQUIRES_CONFIRMATION"], ["REQUIRES_CONFIRMATION"]]);
				expect(await queuedAttemptSends()).toEqual([]);
			});

			test("concurrent charge hooks leave proration invoices awaiting customer confirmation", async () => {
				const subscription = await activeAfterTwoUpgrades();
				const routeCtx = partialFake<
					Parameters<typeof startSubscriptionProrationAutoCharge>[0]
				>({ context });

				const hooks = await Promise.allSettled([
					startSubscriptionProrationAutoCharge(
						routeCtx,
						subscription.id,
						purposes,
					),
					startSubscriptionProrationAutoCharge(
						routeCtx,
						subscription.id,
						purposes,
					),
				]);

				expect(hooks.map((hook) => hook.status)).toEqual([
					"fulfilled",
					"fulfilled",
				]);
				const prorations = (await invoicesOf(subscription.id)).filter(
					(invoice) => invoice.status === "OPEN",
				);
				expect(
					await Promise.all(
						prorations.map((invoice) => intentStatusesOf(invoice.id)),
					),
				).toEqual([["REQUIRES_CONFIRMATION"], ["REQUIRES_CONFIRMATION"]]);
				expect(await queuedAttemptSends()).toEqual([]);
			});
		});

		describe("a proration credit placed on a taxed draft", () => {
			const taxedPlans = async () => {
				const product = await seedProduct(16);
				return {
					pro: await seedPrice(20_000, product.id),
					basic: await seedPrice(10_000, product.id),
				};
			};

			test("an ALWAYS_INVOICE downgrade lowers the draft's VAT with its net", async () => {
				const { pro, basic } = await taxedPlans();
				const subscription = await subscribeSendInvoice(pro.id);
				await midPeriod(subscription.id);
				const [before] = await invoicesOf(subscription.id);
				expect(before).toMatchObject({
					status: "DRAFT",
					subtotal: 20_000,
					tax: 3_200,
				});

				await kit.internalAdapter.updateSubscription(subscription.id, {
					items: [{ price_id: basic.id, quantity: 1 }],
					proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
				});

				const [draft] = await invoicesOf(subscription.id);
				expect(draft).toMatchObject({
					status: "DRAFT",
					subtotal: 15_000,
					tax: 2_400,
					total: 17_400,
					amount_due: 17_400,
				});
				expect(await linesOf(draft!.id)).toEqual([
					{ amount: 20_000, tax_amount: 3_200 },
					{ amount: -5_000, tax_amount: -800 },
				]);
				await expectTotalsMatchLines(draft!.id);
			});

			test("a downgrade credit larger than the draft empties it and keeps the rest pending, net and VAT apart", async () => {
				const { pro, basic } = await taxedPlans();
				const subscription = await subscribeSendInvoice(pro.id);
				await midPeriod(subscription.id);
				const [draft] = await invoicesOf(subscription.id);
				await kit.pool.query(
					"update invoice_line_items set unit_amount = 2000, amount = 2000, tax_amount = 320 where invoice_id = $1",
					[draft!.id],
				);
				await kit.pool.query(
					"update invoices set subtotal = 2000, tax = 320, total = 2320, amount_due = 2320 where id = $1",
					[draft!.id],
				);

				await kit.internalAdapter.updateSubscription(subscription.id, {
					items: [{ price_id: basic.id, quantity: 1 }],
					proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
				});

				expect((await invoicesOf(subscription.id))[0]).toMatchObject({
					subtotal: 0,
					tax: 0,
					total: 0,
				});
				await expectTotalsMatchLines(draft!.id);
				expect(await pendingProration(subscription.id)).toEqual({
					pending_proration_adjustment: -3_000,
					pending_proration_tax: -480,
				});
			});

			test("an immediate prorated cancel whose credit fits the draft is accepted and leaves the used part billed", async () => {
				const product = await seedProduct(16);
				const price = await seedPrice(10_000, product.id);
				const subscription = await subscribeSendInvoice(price.id);
				await setPeriod(
					subscription.id,
					wholeSeconds(Date.now() - 1.5 * DAY_MS),
					wholeSeconds(Date.now() + 28.5 * DAY_MS),
				);
				const [draft] = await invoicesOf(subscription.id);
				expect(draft).toMatchObject({ status: "DRAFT", total: 11_600 });

				const canceled = await runWithTransaction(kit.adapter, () =>
					kit.internalAdapter.cancelSubscription(subscription.id, {
						cancel_at_period_end: false,
						prorate: true,
					}),
				);

				expect(canceled?.status).toBe("CANCELED");
				const [after] = await invoicesOf(subscription.id);
				expect(after).toMatchObject({ subtotal: 500, tax: 80, total: 580 });
				expect(canceled?.proration_credit?.amount).toBe(11_020);
				await expectTotalsMatchLines(draft!.id);
			});

			test("a VAT credit larger than the draft's VAT lowers the VAT to zero and keeps the rest pending", async () => {
				const plan = await seedPrice(20_000);
				const addOn = await seedPrice(10_000, (await seedProduct(16)).id);
				const subscription = await subscribeSendInvoice(plan.id);
				await midPeriod(subscription.id);
				await kit.internalAdapter.updateSubscription(subscription.id, {
					items: [
						{ price_id: plan.id, quantity: 1 },
						{ price_id: addOn.id, quantity: 1 },
					],
					proration_behavior: ProrationBehavior.CREATE_PRORATIONS,
				});
				expect(await pendingProration(subscription.id)).toEqual({
					pending_proration_adjustment: 5_000,
					pending_proration_tax: 800,
				});

				await kit.internalAdapter.updateSubscription(subscription.id, {
					items: [{ price_id: plan.id, quantity: 1 }],
					proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
				});

				const [draft] = await invoicesOf(subscription.id);
				expect(draft).toMatchObject({
					status: "DRAFT",
					subtotal: 15_000,
					tax: 0,
					total: 15_000,
				});
				expect(await linesOf(draft!.id)).toEqual([
					{ amount: 20_000, tax_amount: 0 },
					{ amount: -5_000, tax_amount: 0 },
				]);
				await expectTotalsMatchLines(draft!.id);
				expect(await pendingProration(subscription.id)).toEqual({
					pending_proration_adjustment: 5_000,
					pending_proration_tax: 0,
				});
			});
		});

		describe("a period-end cancel with a downgrade credit pending", () => {
			const renewAt = (subscriptionId: string, periodEnd: Date) =>
				handleSubscriptionRenewal(
					context,
					partialFake<Job<SubscriptionJobData>>({
						id: `renew-${next()}`,
						data: {
							type: "renewal",
							data: {
								subscription_id: subscriptionId,
								period_end: periodEnd.toISOString(),
							},
						},
					}),
					kit.internalAdapter,
					queues,
					kit.adapter,
					DEFAULT_VERSION,
				);

			const canceledEventSubscription = async (subscriptionId: string) => {
				const { rows } = await kit.pool.query<{
					data: { subscription: { status: string } };
				}>(
					"select data from events where type = 'subscription.canceled' and object_id = $1",
					[stripPrefix(subscriptionId)],
				);
				return rows.map((row) => row.data.subscription);
			};

			const endPeriodWithCancelScheduled = async (subscriptionId: string) => {
				await runWithTransaction(kit.adapter, () =>
					kit.internalAdapter.cancelSubscription(subscriptionId, {
						cancel_at_period_end: true,
						prorate: false,
					}),
				);
				const end = wholeSeconds(Date.now() - 1_000);
				await setPeriod(
					subscriptionId,
					wholeSeconds(Date.now() - 30 * DAY_MS),
					end,
				);
				await markInvoicesPaid(subscriptionId);
				return end;
			};

			const prorationBalanceCredits = async (customerId: string) => {
				const { rows } = await kit.pool.query<{ amount: number }>(
					"select amount::int from customer_balance_transactions where customer_id = $1 and type = 'PRORATION_CREDIT' order by created_at",
					[stripPrefix(customerId)],
				);
				return rows.map((row) => row.amount);
			};

			test("writes no KES 0 final invoice and keeps the unplaced credit on the canceled subscription and its event", async () => {
				const pro = await seedPrice(20_000);
				const basic = await seedPrice(10_000, pro.product_id);
				const subscription = await subscribeSendInvoice(pro.id);
				await midPeriod(subscription.id);
				await markInvoicesPaid(subscription.id);
				await kit.internalAdapter.updateSubscription(subscription.id, {
					items: [{ price_id: basic.id, quantity: 1 }],
					proration_behavior: ProrationBehavior.CREATE_PRORATIONS,
				});
				expect(await pendingProration(subscription.id)).toEqual({
					pending_proration_adjustment: -5_000,
					pending_proration_tax: 0,
				});
				const end = await endPeriodWithCancelScheduled(subscription.id);

				await renewAt(subscription.id, end);
				await renewAt(subscription.id, end);

				const canceled = await kit.internalAdapter.findSubscriptionById(
					subscription.id,
				);
				expect(canceled).toMatchObject({ status: "CANCELED" });
				expect(await prorationBalanceCredits(subscription.customer_id)).toEqual(
					[5_000],
				);
				expect(await pendingProration(subscription.id)).toEqual({
					pending_proration_adjustment: 0,
					pending_proration_tax: 0,
				});
				expect(
					(await invoicesOf(subscription.id)).map((invoice) => [
						invoice.status,
						invoice.total,
					]),
				).toEqual([["PAID", 20_000]]);
				expect(await canceledEventSubscription(subscription.id)).toEqual([
					expect.objectContaining({ status: "CANCELED" }),
				]);
			});

			test("a period-end cancel with nothing pending reports no unapplied credit and writes no invoice", async () => {
				const price = await seedPrice(20_000);
				const subscription = await subscribeSendInvoice(price.id);
				await midPeriod(subscription.id);
				await markInvoicesPaid(subscription.id);
				const end = await endPeriodWithCancelScheduled(subscription.id);

				await renewAt(subscription.id, end);

				expect(
					await kit.internalAdapter.findSubscriptionById(subscription.id),
				).toMatchObject({ status: "CANCELED" });
				expect(await prorationBalanceCredits(subscription.customer_id)).toEqual(
					[],
				);
				expect(await invoicesOf(subscription.id)).toHaveLength(1);
			});
		});
	},
);
