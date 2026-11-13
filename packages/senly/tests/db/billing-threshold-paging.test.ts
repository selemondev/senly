import { describe, expect, test } from "vitest";

import { createBillingThresholds } from "@/core/db/adapters/internal/billing-thresholds";

type Row = Record<string, unknown>;
type Filter = { field: string; value: unknown; operator?: string };
type Options = { limit?: number; offset?: number };

const matches = (row: Row, filters: Filter[]): boolean =>
	filters.every(({ field, value, operator }) => {
		if (operator === "in") {
			return Array.isArray(value) && value.includes(row[field]);
		}
		if (operator === "ne") return row[field] !== value;
		return row[field] === value;
	});

const build = (tables: Record<string, Row[]>, pageSize: number) => {
	const findMany = async (
		model: string,
		where: Filter[] = [],
		options: Options = {},
	) => {
		const rows = (tables[model] ?? [])
			.filter((row) => matches(row, where))
			.sort((a, b) => String(a.id).localeCompare(String(b.id)));
		const offset = options.offset ?? 0;
		return rows.slice(offset, offset + (options.limit ?? 100));
	};
	// SAFETY: the threshold helpers read only through findMany and findOne.
	return createBillingThresholds(
		{ findMany, findOne: async () => null } as unknown as Parameters<
			typeof createBillingThresholds
		>[0],
		pageSize,
	);
};

const pad = (n: number) => String(n).padStart(5, "0");

describe("threshold billing paging", () => {
	test("billedSubscriptionIds covers 1,001 subscriptions and their items", async () => {
		const subscriptions = Array.from({ length: 1001 }, (_, index) => ({
			id: `sub_${pad(index)}`,
			customer_id: "cus_1",
			status: "ACTIVE",
			billing_threshold_amount_gte: null,
		}));
		const items = subscriptions.map((subscription, index) => ({
			id: `si_${pad(index)}`,
			subscription_id: subscription.id,
			price_id: "price_threshold",
			ended_at: null,
		}));
		const thresholds = build(
			{
				subscriptions,
				subscription_items: items,
				prices: [
					{
						id: "price_threshold",
						type: "METERED",
						billing_threshold_amount_gte: 100,
					},
				],
			},
			7,
		);
		const ids = await thresholds.billedSubscriptionIds("cus_1");
		expect(ids).toHaveLength(1001);
		expect(new Set(ids).size).toBe(1001);
	});

	test("billedSubscriptionIds reads items past the first page", async () => {
		const subscriptions = [
			{
				id: "sub_a",
				customer_id: "cus_1",
				status: "ACTIVE",
				billing_threshold_amount_gte: null,
			},
		];
		const items = Array.from({ length: 25 }, (_, index) => ({
			id: `si_${pad(index)}`,
			subscription_id: "sub_a",
			price_id: index === 24 ? "price_threshold" : `price_${index}`,
			ended_at: null,
		}));
		const thresholds = build(
			{
				subscriptions,
				subscription_items: items,
				prices: [
					{
						id: "price_threshold",
						type: "METERED",
						billing_threshold_amount_gte: 100,
					},
				],
			},
			4,
		);
		expect(await thresholds.billedSubscriptionIds("cus_1")).toEqual(["sub_a"]);
	});

	test("subscriptionThreshold considers items past the first page", async () => {
		const items = Array.from({ length: 13 }, (_, index) => ({
			id: `si_${pad(index)}`,
			subscription_id: "sub_a",
			price_id: index === 12 ? "price_low" : `price_${index}`,
			ended_at: null,
		}));
		const thresholds = build(
			{
				subscription_items: items,
				prices: [
					{
						id: "price_low",
						type: "METERED",
						billing_threshold_amount_gte: 50,
					},
				],
			},
			5,
		);
		expect(
			await thresholds.subscriptionThreshold({
				id: "sub_a",
				billing_threshold_amount_gte: null,
			} as never),
		).toBe(50);
	});
});
