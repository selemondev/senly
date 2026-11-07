import {
	CollectionMethod,
	Currency,
	PaymentProviders,
	Price,
	Product,
	ProrationBehavior,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { startSubscriptionProrationAutoCharge } from "@/core/api/routes/subscriptions/index";
import { stripPrefix } from "@/core/db/utils";
import { createQueues } from "@/core/queue/queues/queue.config";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import { SUBSCRIPTION_PRORATION_UPDATE_PURPOSE } from "@/core/subscriptions/proration";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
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
			kit = await createTestDatabase();
			redis = await createTestRedis();
			queues = createQueues({
				connection: redis.connection,
				prefix: `test-proration-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
			context = {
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
				phone_number: customer.phone_number ?? "+254700000000",
				provider: PaymentProviders.DARAJA,
			});
			return kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: priceId, quantity: 1 }],
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
				payment_method_id: method.id,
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
				"update invoices set status = 'PAID', amount_paid = total, amount_due = 0, paid_at = now(), finalized_at = coalesce(finalized_at, now()) where subscription_id = $1",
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

		const queuedPaymentInitiations = async () =>
			(
				await queues.payment.getJobs(["waiting", "delayed", "prioritized"])
			).filter((job) => job.name.startsWith("payment:initiate"));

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
					await kit.internalAdapter.updateSubscription(subscription.id, {
						items: [{ price_id: price.id, quantity: 1 }],
						proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
					});
				}
				return subscription;
			};

			test("two upgrades whose commits land before either charge hook both get a prompt", async () => {
				const subscription = await activeAfterTwoUpgrades();
				const routeCtx = { context } as Parameters<
					typeof startSubscriptionProrationAutoCharge
				>[0];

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
				).toEqual([["PROCESSING"], ["PROCESSING"]]);
				expect(await queuedPaymentInitiations()).toHaveLength(2);
			});

			test("two charge hooks running at once send one prompt per proration invoice", async () => {
				const subscription = await activeAfterTwoUpgrades();
				const routeCtx = { context } as Parameters<
					typeof startSubscriptionProrationAutoCharge
				>[0];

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
				).toEqual([["PROCESSING"], ["PROCESSING"]]);
				expect(await queuedPaymentInitiations()).toHaveLength(2);
			});
		});
	},
);
