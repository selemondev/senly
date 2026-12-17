import { describe, expect, test } from "vitest";

import {
	discountAvailability,
	discountResponseAvailability,
} from "@/core/discounts/availability";

const at = new Date("2026-05-01T12:00:00.000Z");
const before = new Date(at.getTime() - 1000);
const after = new Date(at.getTime() + 1000);

const open = {
	active: true,
	deleted: false,
	starts_at: null,
	expires_at: null,
	max_uses: null,
};

describe("discountAvailability", () => {
	test("returns the first failing rule in order", () => {
		expect(discountAvailability(open, at)).toBe("available");
		expect(
			discountAvailability(
				{ ...open, active: false, deleted: true, expires_at: before },
				at,
			),
		).toBe("inactive");
		expect(
			discountAvailability({ ...open, deleted: true, expires_at: before }, at),
		).toBe("deleted");
		expect(
			discountAvailability(
				{ ...open, starts_at: after, expires_at: before },
				at,
			),
		).toBe("not_started");
		expect(
			discountAvailability({ ...open, max_uses: 1, expires_at: before }, at, 5),
		).toBe("expired");
		expect(discountAvailability({ ...open, max_uses: 2 }, at, 2)).toBe(
			"used_up",
		);
	});

	test("starts at the instant and expires at the instant", () => {
		expect(discountAvailability({ ...open, starts_at: at }, at)).toBe(
			"available",
		);
		expect(discountAvailability({ ...open, expires_at: at }, at)).toBe(
			"expired",
		);
		expect(discountAvailability({ ...open, expires_at: after }, at)).toBe(
			"available",
		);
	});

	test("checks max_uses only when the redemption count is given", () => {
		expect(discountAvailability({ ...open, max_uses: 0 }, at)).toBe(
			"available",
		);
		expect(discountAvailability({ ...open, max_uses: 2 }, at, 1)).toBe(
			"available",
		);
		expect(discountAvailability({ ...open, max_uses: null }, at, 99)).toBe(
			"available",
		);
	});

	test("reads a discount response in unix seconds with its redemption count", () => {
		const seconds = Math.floor(at.getTime() / 1000);
		const response = {
			active: true,
			starts_at: seconds,
			expires_at: seconds + 1,
			max_uses: 3,
			times_redeemed: 2,
		};
		expect(discountResponseAvailability(response, at)).toBe("available");
		expect(
			discountResponseAvailability({ ...response, times_redeemed: 3 }, at),
		).toBe("used_up");
		expect(
			discountResponseAvailability({ ...response, expires_at: seconds }, at),
		).toBe("expired");
		expect(
			discountResponseAvailability({ ...response, starts_at: seconds + 1 }, at),
		).toBe("not_started");
		expect(
			discountResponseAvailability({ ...response, active: false }, at),
		).toBe("inactive");
	});
});
