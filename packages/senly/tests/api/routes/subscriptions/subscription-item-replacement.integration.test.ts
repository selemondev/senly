import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import {
	CollectionMethod,
	Currency,
	Model,
	Price,
	Product,
	ProrationBehavior,
	SubscriptionStatus,
	UsageAggregation,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { replacePriceTiers } from "@/core/api/routes/price-tiers/index";
import { stripPrefix } from "@/core/db/utils";
import { createRuntimeEvents } from "@/core/runtime/events";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const DAY_MS = 24 * 60 * 60 * 1000;
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

const replaceTiers = async (
	context: PaymentContext,
	priceId: string,
	tiers: { up_to: number | null; unit_amount: number; flat_amount: number }[],
) => {
	try {
		// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
		const endpoint = replacePriceTiers(rateLimiters) as DirectEndpoint;
		await endpoint({
			method: "PUT",
			params: { price_id: priceId },
			body: { tiers },
			context,
			request: new Request("https://merchant.example.com", { method: "PUT" }),
		});
		return null;
	} catch (error) {
		const cause = error instanceof EndpointError ? error.cause : error;
		if (!(cause instanceof ApiError)) throw error;
		return cause;
	}
};

describe.skipIf(skip !== null)(
	"replacing subscription items with PATCH items (real PostgreSQL)",
	() => {
		let kit: TestDatabase;

		beforeAll(async () => {
			kit = await createTestDatabase();
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		let seq = 0;
		const next = () => {
			seq += 1;
			return String(seq);
		};

		const seedProduct = () =>
			kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Plan ${next()}`,
					type: Product.SERVICE,
				}),
			);

		const seedFlatPrice = async (unitAmount: number) =>
			kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: (await seedProduct()).id,
					unit_amount: unitAmount,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);

		const seedReportedUsagePrice = async (
			unitAmount: number,
			aggregation: UsageAggregation = UsageAggregation.SUM,
			tiers: { up_to: number | null; unit_amount: number }[] = [
				{ up_to: null, unit_amount: unitAmount },
			],
		) => {
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: (await seedProduct()).id,
					currency: Currency.KES,
					type: Price.RECURRING,
					pricing_model: Model.TIERED,
					usage_aggregation: aggregation,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			await kit.internalAdapter.createPriceTiers(
				price.id,
				tiers.map((tier) => ({ ...tier, flat_amount: 0 })),
			);
			return price;
		};

		const subscribe = async (priceId: string) => {
			const key = next();
			const customer = await kit.internalAdapter.createCustomer({
				email: `replace-${key}@example.com`,
				first_name: "Wanjiku",
				phone_number: `+2547${key.padStart(8, "0")}`,
			});
			return kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: priceId, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
		};

		const openPeriod = () => ({
			start: new Date(Date.now() - 30 * DAY_MS),
			end: new Date(Date.now() - 60_000),
		});

		const setPeriod = (subscriptionId: string, start: Date, end: Date) =>
			kit.pool.query(
				"update subscriptions set current_period_start = $2, current_period_end = $3 where id = $1",
				[stripPrefix(subscriptionId), start, end],
			);

		const renewInto = async (
			subscriptionId: string,
			closed: { start: Date; end: Date },
		) => {
			await setPeriod(
				subscriptionId,
				closed.end,
				new Date(closed.end.getTime() + 30 * DAY_MS),
			);
			return kit.internalAdapter.createRenewalInvoice(subscriptionId, closed);
		};

		const report = (itemId: string, quantity: number, at: Date) =>
			kit.internalAdapter.createUsageRecord({
				subscription_item_id: stripPrefix(itemId),
				quantity,
				recorded_at: Math.floor(at.getTime() / 1000),
				idempotency_key: randomUUID(),
			});

		const itemRows = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<{
				id: string;
				price_id: string;
				ended_at: Date | null;
			}>(
				"select id, price_id, ended_at from subscription_items where subscription_id = $1 order by created_at, id",
				[stripPrefix(subscriptionId)],
			);
			return rows;
		};

		const linesOf = async (invoiceId: string) => {
			const { rows } = await kit.pool.query<{
				price_id: string | null;
				quantity: number;
				amount: number;
			}>(
				"select price_id, quantity::int, amount::int from invoice_line_items where invoice_id = $1 order by amount desc",
				[stripPrefix(invoiceId)],
			);
			return rows;
		};

		test("replacing an item that has reported usage ends it and bills that usage once at renewal", async () => {
			const period = openPeriod();
			const usagePrice = await seedReportedUsagePrice(100);
			const flat = await seedFlatPrice(15_000);
			const subscription = await subscribe(usagePrice.id);
			await setPeriod(subscription.id, period.start, period.end);
			const oldItemId = subscription.items[0]!.id;
			await report(oldItemId, 3, new Date(period.start.getTime() + DAY_MS));

			const updated = await kit.internalAdapter.updateSubscription(
				subscription.id,
				{
					items: [{ price_id: flat.id, quantity: 1 }],
					proration_behavior: ProrationBehavior.NONE,
				},
			);

			expect(updated.items.map((item) => item.price.id)).toEqual([flat.id]);
			const rows = await itemRows(subscription.id);
			expect(rows).toHaveLength(2);
			expect(rows[0]).toMatchObject({
				id: stripPrefix(oldItemId),
				ended_at: expect.any(Date),
			});
			expect(rows[1]).toMatchObject({ ended_at: null });
			expect(
				await kit.internalAdapter.findSubscriptionItemById(
					stripPrefix(oldItemId),
				),
			).toBeNull();
			expect(
				(
					await kit.internalAdapter.listSubscriptionItems(
						undefined,
						undefined,
						undefined,
						{ subscription_id: stripPrefix(subscription.id) },
					)
				).data.map((item) => item.price_id),
			).toEqual([flat.id]);
			await expect(report(oldItemId, 1, new Date())).rejects.toThrow(
				/not found/,
			);

			const first = await renewInto(subscription.id, period);
			expect(
				(await linesOf(first!.id)).map((line) => [
					line.price_id,
					line.quantity,
					line.amount,
				]),
			).toEqual([
				[stripPrefix(flat.id), 1, 15_000],
				[stripPrefix(usagePrice.id), 3, 300],
			]);

			const second = await renewInto(subscription.id, {
				start: period.end,
				end: new Date(period.end.getTime() + 30 * DAY_MS),
			});
			expect((await linesOf(second!.id)).map((line) => line.price_id)).toEqual([
				stripPrefix(flat.id),
			]);
		});

		test("replacing an item with no reported usage deletes it", async () => {
			const first = await seedFlatPrice(10_000);
			const second = await seedFlatPrice(12_000);
			const subscription = await subscribe(first.id);

			await kit.internalAdapter.updateSubscription(subscription.id, {
				items: [{ price_id: second.id, quantity: 2 }],
				proration_behavior: ProrationBehavior.NONE,
			});

			expect(await itemRows(subscription.id)).toEqual([
				expect.objectContaining({
					price_id: stripPrefix(second.id),
					ended_at: null,
				}),
			]);
		});

		test("a quantity change keeps the item and bills a MAX usage level once", async () => {
			const period = openPeriod();
			const usagePrice = await seedReportedUsagePrice(
				100,
				UsageAggregation.MAX,
			);
			const subscription = await subscribe(usagePrice.id);
			await setPeriod(subscription.id, period.start, period.end);
			const itemId = subscription.items[0]!.id;
			await report(itemId, 50, new Date(period.start.getTime() + DAY_MS));

			const moved = await kit.internalAdapter.updateSubscription(
				subscription.id,
				{
					items: [{ price_id: usagePrice.id, quantity: 2 }],
					proration_behavior: ProrationBehavior.NONE,
				},
			);
			expect(moved.items.map((item) => [item.id, item.quantity])).toEqual([
				[itemId, 2],
			]);
			await report(
				moved.items[0]!.id,
				50,
				new Date(period.start.getTime() + 2 * DAY_MS),
			);

			expect(await itemRows(subscription.id)).toEqual([
				expect.objectContaining({ id: stripPrefix(itemId), ended_at: null }),
			]);
			const renewal = await renewInto(subscription.id, period);
			expect(
				(await linesOf(renewal!.id)).map((line) => [
					line.price_id,
					line.quantity,
					line.amount,
				]),
			).toEqual([
				[stripPrefix(usagePrice.id), 50, 5_000],
				[stripPrefix(usagePrice.id), 2, 200],
			]);
		});

		test("a plan change back to an earlier price bills its SUM usage on one tier table", async () => {
			const period = openPeriod();
			const usagePrice = await seedReportedUsagePrice(
				100,
				UsageAggregation.SUM,
				[
					{ up_to: 5, unit_amount: 100 },
					{ up_to: null, unit_amount: 50 },
				],
			);
			const flat = await seedFlatPrice(15_000);
			const subscription = await subscribe(usagePrice.id);
			await setPeriod(subscription.id, period.start, period.end);
			await report(
				subscription.items[0]!.id,
				4,
				new Date(period.start.getTime() + DAY_MS),
			);
			await kit.internalAdapter.updateSubscription(subscription.id, {
				items: [{ price_id: flat.id, quantity: 1 }],
			});
			const back = await kit.internalAdapter.updateSubscription(
				subscription.id,
				{ items: [{ price_id: usagePrice.id, quantity: 1 }] },
			);
			await report(
				back.items[0]!.id,
				4,
				new Date(period.start.getTime() + 2 * DAY_MS),
			);

			const rows = await itemRows(subscription.id);
			expect(rows.map((row) => [row.price_id, row.ended_at === null])).toEqual([
				[stripPrefix(usagePrice.id), false],
				[stripPrefix(usagePrice.id), true],
			]);
			const renewal = await renewInto(subscription.id, period);
			expect(
				(await linesOf(renewal!.id)).map((line) => [
					line.price_id,
					line.quantity,
					line.amount,
				]),
			).toEqual([
				[stripPrefix(usagePrice.id), 8, 650],
				[stripPrefix(usagePrice.id), 1, 100],
			]);
		});

		test("tiers stay locked while an ended item still has unbilled usage at that price", async () => {
			const period = {
				start: new Date(Date.now() - 30 * DAY_MS),
				end: new Date(Date.now() + 60_000),
			};
			const usagePrice = await seedReportedUsagePrice(100);
			const flat = await seedFlatPrice(15_000);
			const subscription = await subscribe(usagePrice.id);
			await setPeriod(subscription.id, period.start, period.end);
			await kit.pool.query(
				"update subscriptions set status = $2 where id = $1",
				[stripPrefix(subscription.id), SubscriptionStatus.ACTIVE],
			);
			await report(
				subscription.items[0]!.id,
				3,
				new Date(period.start.getTime() + DAY_MS),
			);
			await kit.internalAdapter.updateSubscription(subscription.id, {
				items: [{ price_id: flat.id, quantity: 1 }],
			});
			const context = partialFake<PaymentContext & { requestId: string }>({
				options: { version: "2026-11-26" },
				version: "2026-11-26",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: createRuntimeEvents(),
				requestId: "price-tier-guard-test",
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			});
			const newTiers = [{ up_to: null, unit_amount: 500, flat_amount: 0 }];

			const refused = await replaceTiers(context, usagePrice.id, newTiers);
			expect([refused?.errorCode, Number(refused?.statusCode)]).toEqual([
				"PRICE_HAS_ACTIVE_SUBSCRIPTIONS",
				409,
			]);

			const renewal = await renewInto(subscription.id, period);
			expect(
				(await linesOf(renewal!.id)).map((line) => [
					line.price_id,
					line.amount,
				]),
			).toEqual([
				[stripPrefix(flat.id), 15_000],
				[stripPrefix(usagePrice.id), 300],
			]);
			expect(await replaceTiers(context, usagePrice.id, newTiers)).toBeNull();
		});
	},
);
