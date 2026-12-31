import { daraja } from "@senly/provider/daraja";
import { beforeAll, afterAll, describe, expect, test } from "vitest";

import {
	DEFAULT_DUNNING_CONFIG,
	dunningReminderAt,
	MAX_DUNNING_PROMPTS_PER_DAY,
	planNextRetry,
	plannedDunningRetries,
	snapToWindow,
} from "@/core/subscriptions/retry-policy";
import { zonedParts } from "@/core/subscriptions/zoned-time";
import { installCatalog } from "@/test-support/provider-scope";

const ZONE = "America/New_York";
const INVOICE_ID = "6f1c1e0a-6b0e-4f0a-9d44-0a8d6c7e1b11";
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const { start: WINDOW_START, end: WINDOW_END } =
	DEFAULT_DUNNING_CONFIG.retryHours;

const SPRING_FORWARD = new Date("2027-03-14T07:00:00.000Z");
const FALL_BACK = new Date("2027-11-07T06:00:00.000Z");

const localMinutes = (at: Date): number => {
	const parts = zonedParts(at, ZONE);
	return parts.hour * 60 + parts.minute;
};

const localDay = (at: Date): string => {
	const parts = zonedParts(at, ZONE);
	return `${parts.year}-${parts.month}-${parts.day}`;
};

const insideWindow = (at: Date): boolean => {
	const minutes = localMinutes(at);
	return minutes >= WINDOW_START * 60 && minutes < WINDOW_END * 60;
};

const sweep = (from: Date, days: number, stepMinutes: number): Date[] => {
	const instants: Date[] = [];
	for (
		let at = from.getTime();
		at < from.getTime() + days * DAY_MS;
		at += stepMinutes * MINUTE_MS
	) {
		instants.push(new Date(at));
	}
	return instants;
};

const RETRY_CODES = [
	"insufficient_funds",
	"transaction_cancelled",
	"customer_unreachable",
	"provider_unavailable",
] as const;

const planAcross = (failedAt: Date, code: string, attempt: number) =>
	planNextRetry({
		code,
		attempt,
		failedAt,
		firstFailureAt: new Date(failedAt.getTime() - DAY_MS),
		zone: ZONE,
		invoiceId: INVOICE_ID,
		config: { ...DEFAULT_DUNNING_CONFIG, paydayWindow: false },
	});

describe("zone fixtures", () => {
	test("14 March 2027 skips 02:00 to 03:00 and 7 November 2027 repeats 01:00 to 02:00", () => {
		expect(zonedParts(new Date("2027-03-14T06:59:00.000Z"), ZONE).hour).toBe(1);
		expect(zonedParts(SPRING_FORWARD, ZONE).hour).toBe(3);
		expect(zonedParts(new Date("2027-11-07T05:30:00.000Z"), ZONE).hour).toBe(1);
		expect(zonedParts(new Date("2027-11-07T06:30:00.000Z"), ZONE).hour).toBe(1);
		expect(zonedParts(new Date("2027-11-07T07:00:00.000Z"), ZONE).hour).toBe(2);
	});
});

describe("snapToWindow across the 14 March 2027 clock change", () => {
	test.each([
		["01:30 before the gap", "2027-03-14T06:30:00.000Z"],
		["03:00 right after the gap", "2027-03-14T07:00:00.000Z"],
		["07:59 after the gap", "2027-03-14T11:59:00.000Z"],
		["20:00 on the day", "2027-03-15T00:00:00.000Z"],
	])(
		"moves %s to a first-window instant inside 08:00 to 20:00",
		(_label, iso) => {
			const snapped = snapToWindow(new Date(iso), {
				zone: ZONE,
				invoiceId: INVOICE_ID,
				config: DEFAULT_DUNNING_CONFIG,
			});
			expect(insideWindow(snapped)).toBe(true);
			expect(snapped.getTime()).toBeGreaterThanOrEqual(new Date(iso).getTime());
		},
	);

	test("the first window instant of 14 March is 08:00 local, 12:00 UTC, with no spread", () => {
		const snapped = snapToWindow(new Date("2027-03-14T06:30:00.000Z"), {
			zone: ZONE,
			invoiceId: INVOICE_ID,
			config: { ...DEFAULT_DUNNING_CONFIG, spreadMinutes: 0 },
		});
		expect(snapped.toISOString()).toBe("2027-03-14T12:00:00.000Z");
	});
});

describe("retries planned across 14 March 2027 in America/New_York", () => {
	const instants = sweep(new Date("2027-03-10T00:00:00.000Z"), 8, 30);

	test.each(RETRY_CODES)(
		"every %s retry lands inside 08:00 to 20:00 local",
		(code) => {
			for (const attempt of [1, 2, 3, 4]) {
				for (const failedAt of instants) {
					const plan = planAcross(failedAt, code, attempt);
					if (plan.nextAttemptAt === null) continue;
					expect(
						insideWindow(plan.nextAttemptAt),
						`${code} attempt ${attempt} after ${failedAt.toISOString()} -> ${plan.nextAttemptAt.toISOString()}`,
					).toBe(true);
					expect(plan.nextAttemptAt.getTime()).toBeGreaterThan(
						failedAt.getTime(),
					);
				}
			}
		},
	);

	test("a one-day delay from 13 March 19:00 local lands on 14 March between 08:00 and 20:00", () => {
		const failedAt = new Date("2027-03-14T00:00:00.000Z");
		expect(localDay(failedAt)).toBe("2027-3-13");
		const plan = planAcross(failedAt, "transaction_cancelled", 1);
		expect(plan.nextAttemptAt).not.toBeNull();
		expect(localDay(plan.nextAttemptAt!)).toBe("2027-3-14");
		expect(insideWindow(plan.nextAttemptAt!)).toBe(true);
	});

	test("every prompt of a planned episode starting 12 March lands inside the window", () => {
		const planned = plannedDunningRetries({
			attemptCount: 1,
			nextPaymentAttempt: snapToWindow(new Date("2027-03-12T15:00:00.000Z"), {
				zone: ZONE,
				invoiceId: INVOICE_ID,
				config: DEFAULT_DUNNING_CONFIG,
			}),
			dunningStartedAt: new Date("2027-03-11T15:00:00.000Z"),
			zone: ZONE,
			invoiceId: INVOICE_ID,
			config: { ...DEFAULT_DUNNING_CONFIG, paydayWindow: false },
			autoCharge: true,
		});
		expect(planned.length).toBeGreaterThan(1);
		for (const at of planned) {
			expect(insideWindow(at), at.toISOString()).toBe(true);
		}
	});
});

describe("retries planned across 7 November 2027 in America/New_York", () => {
	const instants = sweep(new Date("2027-11-03T00:00:00.000Z"), 8, 30);

	test.each(RETRY_CODES)(
		"every %s retry lands inside 08:00 to 20:00 local",
		(code) => {
			for (const attempt of [1, 2, 3, 4]) {
				for (const failedAt of instants) {
					const plan = planAcross(failedAt, code, attempt);
					if (plan.nextAttemptAt === null) continue;
					expect(
						insideWindow(plan.nextAttemptAt),
						`${code} attempt ${attempt} after ${failedAt.toISOString()} -> ${plan.nextAttemptAt.toISOString()}`,
					).toBe(true);
					expect(plan.nextAttemptAt.getTime()).toBeGreaterThan(
						failedAt.getTime(),
					);
				}
			}
		},
	);

	test("a one-day delay from 6 November 19:00 local lands on 7 November between 08:00 and 20:00", () => {
		const failedAt = new Date("2027-11-06T23:00:00.000Z");
		expect(localDay(failedAt)).toBe("2027-11-6");
		const plan = planAcross(failedAt, "transaction_cancelled", 1);
		expect(plan.nextAttemptAt).not.toBeNull();
		expect(localDay(plan.nextAttemptAt!)).toBe("2027-11-7");
		expect(insideWindow(plan.nextAttemptAt!)).toBe(true);
	});

	test("chained hourly provider retries from the evening of 6 November put at most 3 prompts on 7 November", () => {
		const firstFailureAt = new Date("2027-11-06T22:00:00.000Z");
		const sent: Date[] = [firstFailureAt];
		let failedAt = firstFailureAt;
		for (let step = 0; step < 40; step++) {
			const plan = planNextRetry({
				code: "provider_unavailable",
				attempt: 1,
				failedAt,
				firstFailureAt,
				zone: ZONE,
				invoiceId: INVOICE_ID,
				config: { ...DEFAULT_DUNNING_CONFIG, paydayWindow: false },
				sentPrompts: sent,
			});
			if (plan.nextAttemptAt === null) break;
			expect(
				insideWindow(plan.nextAttemptAt),
				plan.nextAttemptAt.toISOString(),
			).toBe(true);
			sent.push(plan.nextAttemptAt);
			failedAt = plan.nextAttemptAt;
		}
		const perDay = new Map<string, number>();
		for (const at of sent) {
			perDay.set(localDay(at), (perDay.get(localDay(at)) ?? 0) + 1);
		}
		expect(perDay.get("2027-11-7")).toBeGreaterThan(0);
		for (const count of perDay.values()) {
			expect(count).toBeLessThanOrEqual(MAX_DUNNING_PROMPTS_PER_DAY);
		}
	});

	test("a full 7 November with three prompts sent moves the next retry to 8 November inside the window", () => {
		const sentPrompts = [
			new Date("2027-11-07T13:00:00.000Z"),
			new Date("2027-11-07T14:00:00.000Z"),
			new Date("2027-11-07T15:00:00.000Z"),
		];
		const plan = planNextRetry({
			code: "provider_unavailable",
			attempt: 1,
			failedAt: sentPrompts[2]!,
			firstFailureAt: new Date("2027-11-06T15:00:00.000Z"),
			zone: ZONE,
			invoiceId: INVOICE_ID,
			config: { ...DEFAULT_DUNNING_CONFIG, paydayWindow: false },
			sentPrompts,
		});
		expect(plan.nextAttemptAt).not.toBeNull();
		expect(localDay(plan.nextAttemptAt!)).toBe("2027-11-8");
		expect(insideWindow(plan.nextAttemptAt!)).toBe(true);
	});
});

describe("a window that holds the changed hour in America/New_York", () => {
	const config = {
		...DEFAULT_DUNNING_CONFIG,
		retryHours: { start: 1, end: 4 },
		spreadMinutes: 0,
		paydayWindow: false as const,
	};
	const inWindow = (at: Date): boolean => {
		const hour = zonedParts(at, ZONE).hour;
		return hour >= 1 && hour < 4;
	};

	test.each([
		["14 March", "2027-03-13T12:00:00.000Z"],
		["7 November", "2027-11-06T12:00:00.000Z"],
	])(
		"snaps every instant around %s into 01:00 to 04:00 local",
		(_label, from) => {
			for (const at of sweep(new Date(from), 2, 15)) {
				const snapped = snapToWindow(at, {
					zone: ZONE,
					invoiceId: INVOICE_ID,
					config,
				});
				expect(
					inWindow(snapped),
					`${at.toISOString()} -> ${snapped.toISOString()}`,
				).toBe(true);
				expect(snapped.getTime()).toBeGreaterThanOrEqual(at.getTime());
			}
		},
	);
});

describe("mobile payment reminder delivery", () => {
	let restoreCatalog: () => void;
	beforeAll(() => {
		restoreCatalog = installCatalog({
			providers: { daraja: daraja() },
			mode: "test",
			transfers: [],
		});
	});
	afterAll(() => restoreCatalog());

	const policy = {
		currency: "KES",
		startedAt: new Date("2027-03-12T16:00:00Z"),
		invoiceId: INVOICE_ID,
		zone: ZONE,
		lastFailureCode: "transaction_cancelled",
		config: { ...DEFAULT_DUNNING_CONFIG, spreadMinutes: 0 },
	};
	test("the 24-hour notice stays inside local hours across a spring clock change", () => {
		expect(
			dunningReminderAt({ ...policy, at: new Date("2027-03-14T12:00:00Z") }),
		).toEqual(new Date("2027-03-13T13:00:00Z"));
	});
	test("an insufficient funds notice waits for payday when the lead would put it before payday", () => {
		const at = new Date("2027-03-25T12:00:00Z");
		expect(
			dunningReminderAt({
				...policy,
				at,
				lastFailureCode: "insufficient_funds",
			}),
		).toBeNull();
		expect(dunningReminderAt({ ...policy, at })).toEqual(
			new Date("2027-03-24T12:00:00Z"),
		);
	});
});

describe("renewal checkpoints near a closed window", () => {
	test("skips the final checkpoint when London's only remaining hour disappears", () => {
		const failedAt = new Date("2026-03-28T08:00:00Z");
		const plan = planNextRetry({
			code: null,
			attempt: 1,
			failedAt,
			firstFailureAt: failedAt,
			zone: "Europe/London",
			invoiceId: INVOICE_ID,
			config: {
				...DEFAULT_DUNNING_CONFIG,
				retryHours: { start: 1, end: 2 },
				retryDelaysDays: [1],
			},
		});
		expect(plan.nextAttemptAt).toBeNull();
	});

	test.each([
		[0, "2026-04-29T00:00:00Z"],
		[3, "2026-05-29T00:00:00Z"],
	])(
		"skips London's missing payday hour with %i reminders already sent on April 29",
		(sent, expected) => {
			const failedAt = new Date("2026-03-09T21:00:00Z");
			const plan = planNextRetry({
				code: "insufficient_funds",
				attempt: 1,
				failedAt,
				firstFailureAt: failedAt,
				zone: "Europe/London",
				invoiceId: INVOICE_ID,
				sentPrompts: Array.from(
					{ length: sent },
					(_, index) =>
						new Date(Date.parse("2026-04-29T00:00:00Z") + index * MINUTE_MS),
				),
				config: {
					...DEFAULT_DUNNING_CONFIG,
					retryHours: { start: 1, end: 2 },
					spreadMinutes: 0,
					retryDelaysDays: [1, 30, 30, 30],
					paydayWindow: { fromDay: 29, toDay: 29 },
				},
			});
			expect(plan.nextAttemptAt).toEqual(new Date(expected));
		},
	);

	test("a payday on the 31st skips February", () => {
		const failedAt = new Date("2027-02-01T08:00:00Z");
		const plan = planNextRetry({
			code: "insufficient_funds",
			attempt: 1,
			failedAt,
			firstFailureAt: failedAt,
			zone: "Africa/Nairobi",
			invoiceId: INVOICE_ID,
			config: {
				...DEFAULT_DUNNING_CONFIG,
				retryHours: { start: 9, end: 17 },
				spreadMinutes: 0,
				retryDelaysDays: [1, 30, 30],
				paydayWindow: { fromDay: 31, toDay: 31 },
			},
		});
		expect(plan.nextAttemptAt).toEqual(new Date("2027-03-31T06:00:00Z"));
	});
	test("waits until the 25th when the 5th has closed in Nairobi", () => {
		const failedAt = new Date("2027-04-04T15:00:00Z");
		const plan = planNextRetry({
			code: "insufficient_funds",
			attempt: 1,
			failedAt,
			firstFailureAt: failedAt,
			zone: "Africa/Nairobi",
			invoiceId: INVOICE_ID,
			config: {
				...DEFAULT_DUNNING_CONFIG,
				retryHours: { start: 9, end: 17 },
				spreadMinutes: 0,
				retryDelaysDays: [1, 30],
				paydayWindow: { fromDay: 25, toDay: 5 },
			},
		});
		expect(plan.nextAttemptAt).toEqual(new Date("2027-04-25T06:00:00Z"));
	});
});
