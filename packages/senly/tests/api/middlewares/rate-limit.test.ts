import { describe, expect, it } from "vitest";

import {
	computeRateLimitRetryAfter,
	describeWindow,
	formatRateLimitMessage,
} from "@/core/api/middlewares/rate-limit";

describe("describeWindow", () => {
	it("renders single units without a count", () => {
		expect(describeWindow(1)).toBe("second");
		expect(describeWindow(60)).toBe("minute");
		expect(describeWindow(3600)).toBe("hour");
	});

	it("renders exact multi-unit windows", () => {
		expect(describeWindow(5)).toBe("5 seconds");
		expect(describeWindow(120)).toBe("2 minutes");
		expect(describeWindow(7200)).toBe("2 hours");
	});
});

describe("formatRateLimitMessage", () => {
	it("derives wording from the config, never hard-coding 'per minute'", () => {
		expect(formatRateLimitMessage(50, 60)).toBe(
			"Rate limit exceeded. Maximum 50 requests per minute.",
		);
		expect(formatRateLimitMessage(10, 5)).toBe(
			"Rate limit exceeded. Maximum 10 requests per 5 seconds.",
		);
		expect(formatRateLimitMessage(100, 120)).toBe(
			"Rate limit exceeded. Maximum 100 requests per 2 minutes.",
		);
	});
});

describe("computeRateLimitRetryAfter", () => {
	it("rounds up the remaining interval once, even across a second boundary", () => {
		expect(computeRateLimitRetryAfter(60_100, 950)).toBe(60);
		expect(computeRateLimitRetryAfter(60_100, 100)).toBe(60);
		expect(computeRateLimitRetryAfter(60_100, 99)).toBe(61);
	});

	it("floors at one second instead of zero", () => {
		expect(computeRateLimitRetryAfter(100_000, 99_000)).toBe(1);
		expect(computeRateLimitRetryAfter(100_000, 100_000)).toBe(1);
	});

	it("never returns a negative retry", () => {
		expect(computeRateLimitRetryAfter(100_000, 150_000)).toBe(1);
	});
});
