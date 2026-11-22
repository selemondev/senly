import { describe, expect, test } from "vitest";

import {
	attemptWindowAt,
	promptWindowMs,
	transferWindowMs,
} from "@/core/payments/attempts/windows";

const WINDOW = {
	expiresAfterMs: 900_000,
	minExpiresAfterMs: 300_000,
	watchGraceMs: 3_600_000,
	minWatchGraceMs: 600_000,
};

describe("attempt windows", () => {
	test("a prompt window keeps the provider's lifetime and is watched at least until it expires", () => {
		expect(
			promptWindowMs({ promptExpiresAfterMs: 1_000, promptWatchAfterMs: 500 }),
		).toEqual({ expiresAfterMs: 1_000, watchAfterMs: 1_000 });
	});

	test("a provider with no prompt lifetime gives no window", () => {
		expect(
			promptWindowMs({ promptExpiresAfterMs: null, promptWatchAfterMs: null }),
		).toBeNull();
	});

	test("a crowded amount gets the 300 s reservation and 600 s grace", () => {
		expect(transferWindowMs(WINDOW, true)).toEqual({
			expiresAfterMs: 300_000,
			watchAfterMs: 900_000,
		});
	});

	test("a quiet amount gets the configured 900 s reservation and 3600 s grace", () => {
		expect(transferWindowMs(WINDOW, false)).toEqual({
			expiresAfterMs: 900_000,
			watchAfterMs: 4_500_000,
		});
	});

	test("a tunable below its minimum is raised to the minimum", () => {
		expect(
			transferWindowMs(
				{ ...WINDOW, expiresAfterMs: 1, watchGraceMs: 1 },
				false,
			),
		).toEqual({ expiresAfterMs: 300_000, watchAfterMs: 900_000 });
	});

	test("expires_at and watch_until count from the creation time", () => {
		expect(
			attemptWindowAt(new Date("2026-11-21T00:00:00.000Z"), {
				expiresAfterMs: 300_000,
				watchAfterMs: 86_400_000,
			}),
		).toEqual({
			expires_at: new Date("2026-11-21T00:05:00.000Z"),
			watch_until: new Date("2026-11-22T00:00:00.000Z"),
		});
	});
});
