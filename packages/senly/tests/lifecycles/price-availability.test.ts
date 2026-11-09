import { describe, expect, test } from "vitest";

import { priceAvailability } from "@/core/prices/availability";

describe("priceAvailability", () => {
	test("archived wins over inactive", () => {
		expect(priceAvailability({ active: true, archived_at: null })).toBe(
			"available",
		);
		expect(priceAvailability({ active: false, archived_at: null })).toBe(
			"inactive",
		);
		expect(
			priceAvailability({
				active: false,
				archived_at: new Date("2026-05-01T12:00:00.000Z"),
			}),
		).toBe("archived");
		expect(
			priceAvailability({ active: true, archived_at: 1_700_000_000 }),
		).toBe("archived");
	});
});
