import { ApiError } from "@senly/errors";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import { createMeteringKit, DAY_MS, type MeteringSeeds } from "./kit";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)(
	"moving an item between meters and deactivating the meter it left (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let seeds: MeteringSeeds;

		beforeAll(async () => {
			kit = await createTestDatabase();
			seeds = createMeteringKit(kit);
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		const deactivate = async (meterId: string) => {
			try {
				const meter = await kit.internalAdapter.updateMeter(meterId, {
					active: false,
				});
				return meter.active ? "active" : "deactivated";
			} catch (error) {
				return error instanceof ApiError
					? `${error.statusCode} ${error.errorCode}`
					: String(error);
			}
		};

		const itemRows = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<{
				id: string;
				price_id: string;
				copied_from_item_id: string | null;
				ended_at: Date | null;
				quantity: number;
			}>(
				"select id, price_id, copied_from_item_id, ended_at, quantity from subscription_items where subscription_id = $1 order by created_at, id",
				[stripPrefix(subscriptionId)],
			);
			return rows;
		};

		const swapFixture = async () => {
			const window = seeds.openPeriod();
			const from = await seeds.seedMeter();
			const to = await seeds.seedMeter();
			const onFrom = await seeds.seedMeteredPrice(from.id, 100);
			const onTo = await seeds.seedMeteredPrice(to.id, 10);
			const licensed = await seeds.seedLicensedPrice();
			const customer = await seeds.seedCustomer();
			const subscription = await seeds.subscribe(customer.id, [
				licensed.id,
				onFrom.id,
			]);
			await seeds.setPeriod(subscription.id, window.start, window.end);
			const item = seeds.itemOf(subscription, onFrom.id);
			return {
				window,
				from,
				to,
				onFrom,
				onTo,
				customer,
				subscription,
				item,
			};
		};

		test("moving an item from one meter to another keeps the item id and bills the first meter up to the change", async () => {
			const { window, from, to, onTo, customer, subscription, item } =
				await swapFixture();
			await seeds.recordEvent(
				customer.external_id!,
				from.event_name,
				{ quantity: 3 },
				new Date(Date.now() - 10 * DAY_MS),
			);
			await seeds.recordEvent(
				customer.external_id!,
				to.event_name,
				{ quantity: 4 },
				new Date(Date.now() - 5 * DAY_MS),
			);

			const moved = await kit.internalAdapter.updateSubscriptionItem(item.id, {
				price_id: onTo.id,
				proration_behavior: "NONE",
			});
			const rows = await itemRows(subscription.id);
			const renewal = await seeds.closePeriod(subscription.id, window);

			expect(moved.id).toBe(item.id);
			expect(
				rows.filter((row) => row.copied_from_item_id === null),
			).toHaveLength(2);
			const ended = rows.filter((row) => row.copied_from_item_id !== null);
			expect(ended).toHaveLength(1);
			expect(ended[0]).toMatchObject({
				copied_from_item_id: stripPrefix(item.id),
				ended_at: expect.any(Date),
			});
			expect(renewal.lines).toHaveLength(2);
			const [first, second] = renewal.lines;
			expect(first).toMatchObject({
				quantity: 3,
				amount: 300,
				period_start: window.start,
			});
			expect(first!.period_end.getTime()).toBe(ended[0]!.ended_at!.getTime());
			expect(second).toMatchObject({
				quantity: 4,
				amount: 40,
				period_start: window.start,
				period_end: window.end,
			});
		}, 30_000);

		test("a price change inside one meter and a quantity-only update write no ended copy", async () => {
			const { from, onFrom, subscription, item } = await swapFixture();
			const sameMeter = await seeds.seedMeteredPrice(from.id, 50);

			await kit.internalAdapter.updateSubscriptionItem(item.id, {
				price_id: sameMeter.id,
				proration_behavior: "NONE",
			});
			await kit.internalAdapter.updateSubscriptionItem(item.id, {
				quantity: 3,
				proration_behavior: "NONE",
			});
			const rows = await itemRows(subscription.id);

			expect(rows).toHaveLength(2);
			expect(rows.every((row) => row.copied_from_item_id === null)).toBe(true);
			expect(rows.every((row) => row.ended_at === null)).toBe(true);
			expect(rows.find((row) => row.id === stripPrefix(item.id))).toMatchObject(
				{ price_id: stripPrefix(sameMeter.id), quantity: 3 },
			);
			expect(rows.some((row) => row.price_id === stripPrefix(onFrom.id))).toBe(
				false,
			);
		}, 30_000);

		test("the meter an item left cannot be deactivated before the renewal that bills it, and can after", async () => {
			const { window, from, to, onTo, subscription, item } =
				await swapFixture();
			await kit.internalAdapter.updateSubscriptionItem(item.id, {
				price_id: onTo.id,
				proration_behavior: "NONE",
			});

			const before = await deactivate(from.id);
			await seeds.closePeriod(subscription.id, window);
			const after = await deactivate(from.id);
			const stillBilled = await deactivate(to.id);

			expect(before).toBe("409 METER_IN_USE");
			expect(after).toBe("deactivated");
			expect(stillBilled).toBe("409 METER_IN_USE");
		}, 30_000);

		test("deactivating a meter whose only remaining item is ended and already billed succeeds, and is refused while that item is unbilled", async () => {
			const window = seeds.openPeriod();
			const meter = await seeds.seedMeter();
			const metered = await seeds.seedMeteredPrice(meter.id, 100);
			const licensed = await seeds.seedLicensedPrice();
			const customer = await seeds.seedCustomer();
			const subscription = await seeds.subscribe(customer.id, [
				licensed.id,
				metered.id,
			]);
			await seeds.setPeriod(subscription.id, window.start, window.end);
			await kit.internalAdapter.deleteSubscriptionItem(
				seeds.itemOf(subscription, metered.id).id,
			);

			const unbilled = await deactivate(meter.id);
			await seeds.closePeriod(subscription.id, window);
			const billed = await deactivate(meter.id);

			expect([unbilled, billed]).toEqual(["409 METER_IN_USE", "deactivated"]);
		}, 30_000);

		test("a meter whose item ended in an earlier period can be deactivated at once", async () => {
			const window = seeds.period();
			const meter = await seeds.seedMeter();
			const metered = await seeds.seedMeteredPrice(meter.id, 100);
			const licensed = await seeds.seedLicensedPrice();
			const customer = await seeds.seedCustomer();
			const subscription = await seeds.subscribe(customer.id, [
				licensed.id,
				metered.id,
			]);
			await seeds.setPeriod(subscription.id, window.start, window.end);
			await kit.pool.query(
				"update subscription_items set ended_at = $2 where id = $1",
				[
					stripPrefix(seeds.itemOf(subscription, metered.id).id),
					new Date(window.start.getTime() - DAY_MS),
				],
			);

			expect(await deactivate(meter.id)).toBe("deactivated");
		}, 30_000);
	},
);
