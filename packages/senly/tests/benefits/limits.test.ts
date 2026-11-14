import { describe, expect, test } from "vitest";

import { mergeLimits } from "@/core/benefits/limits";

const grant = (key: string, limit: number) => ({
	key,
	limit,
	benefit_id: `ben_${key}`,
	subscription_id: "sub_1",
});

describe("mergeLimits used and remaining", () => {
	test("reports zero used when no count exists for the key", () => {
		expect(mergeLimits([grant("seats", 5)], [], new Map())).toEqual([
			expect.objectContaining({
				key: "seats",
				limit: 5,
				used: 0,
				remaining: 5,
			}),
		]);
	});

	test("subtracts the stored count from the limit", () => {
		expect(
			mergeLimits([grant("seats", 5)], [], new Map([["seats", 3]])),
		).toEqual([
			expect.objectContaining({
				key: "seats",
				limit: 5,
				used: 3,
				remaining: 2,
			}),
		]);
	});

	test("shows a negative remaining when an override lowers the limit under used", () => {
		const merged = mergeLimits(
			[grant("seats", 10)],
			[
				{
					key: "seats",
					limit: 2,
					subscription_id: "sub_1",
					override_id: "eov_1",
				},
			],
			new Map([["seats", 6]]),
		);
		expect(merged).toEqual([
			{
				key: "seats",
				limit: 2,
				used: 6,
				remaining: -4,
				source: {
					kind: "override",
					subscription_id: "sub_1",
					override_id: "eov_1",
				},
			},
		]);
	});

	test("ignores counts for keys without a limit", () => {
		expect(mergeLimits([], [], new Map([["seats", 3]]))).toEqual([]);
	});
});
