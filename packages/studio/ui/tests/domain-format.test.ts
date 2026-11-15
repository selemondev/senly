import { describe, expect, it } from "vitest";

import {
	CHECKOUT_SESSION_STATUS_TONES,
	DELIVERY_STATUS_TONES,
	formatDuration,
	formatListDate,
	formatListTime,
	formatMoneyCompact,
	formatRecordTime,
	formatStreamTime,
	formatRelativeTime,
	isPastDue,
	listTimeTitle,
	moneyTitle,
	PAYMENT_INTENT_STATUS_TONES,
	shortId,
	SUBSCRIPTION_STATUS_TONES,
} from "../src/lib/domain-format";

describe("shortId", () => {
	it("keeps the type prefix and collapses the uuid to its ends", () => {
		expect(shortId("pi_40090000-0000-4000-8000-000000895440")).toBe(
			"pi_4009…5440",
		);
	});

	it("shortens a bare uuid that has no `_` prefix", () => {
		expect(shortId("40090000-0000-4000-8000-000000895440")).toBe("4009…5440");
	});

	it("leaves an id too short to shorten unchanged", () => {
		expect(shortId("pi_abc")).toBe("pi_abc");
		expect(shortId("short")).toBe("short");
		expect(shortId("")).toBe("");
	});
});

describe("CHECKOUT_SESSION_STATUS_TONES", () => {
	it("reads a finished checkout session as positive and a lapsed one as neutral", () => {
		expect(CHECKOUT_SESSION_STATUS_TONES.COMPLETE).toBe("positive");
		expect(CHECKOUT_SESSION_STATUS_TONES.EXPIRED).toBe("neutral");
	});
});

const local = (
	y: number,
	m: number,
	d: number,
	h = 0,
	min = 0,
	s = 0,
): string => new Date(y, m, d, h, min, s).toISOString();
const plain = (text: string): string => text.replace(/[\u00a0\u202f]/g, " ");
const NOW = new Date(2026, 9, 1, 12, 0, 0);

describe("formatListTime", () => {
	it("shows month, day and time in the current year", () => {
		expect(plain(formatListTime(local(2026, 0, 4, 17, 2), NOW))).toBe(
			"Jan 4, 17:02",
		);
	});
	it("shows the date with its year in any other year", () => {
		expect(formatListTime(local(2025, 0, 4, 17, 2), NOW)).toBe("Jan 4, 2025");
	});
	it("dashes a missing value and keeps an unparseable one", () => {
		expect(formatListTime(null, NOW)).toBe("—");
		expect(formatListTime("not a date", NOW)).toBe("not a date");
	});
});

describe("formatMoneyCompact", () => {
	it("drops decimals for whole amounts and keeps them otherwise", () => {
		expect(plain(formatMoneyCompact(150_000, "KES"))).toBe("KES 1,500");
		expect(plain(formatMoneyCompact(150_050, "KES"))).toBe("KES 1,500.50");
		expect(plain(formatMoneyCompact(0, "KES"))).toBe("KES 0");
		expect(plain(formatMoneyCompact(-150_000, "KES"))).toBe("-KES 1,500");
	});
	it("states the raw stored units", () => {
		expect(moneyTitle(150_000, "kes")).toBe(
			"Stored as 150000 (KES minor units)",
		);
	});
});

describe("formatRecordTime", () => {
	it("is relative within a day, in both directions", () => {
		const now = new Date(2026, 9, 1, 12, 0, 0);
		expect(plain(formatRecordTime(local(2026, 9, 1, 11, 56), now))).toMatch(
			/^4\s?(m|min\.?) ago$/,
		);
		expect(plain(formatRecordTime(local(2026, 9, 1, 15, 0), now))).toMatch(
			/^in 3\s?(h|hr\.?)$/,
		);
	});
	it("is absolute from a day onward, with the year in another year", () => {
		const now = new Date(2026, 9, 1, 12, 0, 0);
		expect(formatRecordTime(local(2026, 8, 3, 14, 2), now)).toBe(
			"Sep 3, 14:02",
		);
		expect(formatRecordTime(local(2025, 8, 3, 14, 2), now)).toBe("Sep 3, 2025");
	});
	it("dashes a missing value", () => {
		expect(formatRecordTime(null, NOW)).toBe("—");
	});
});

describe("formatStreamTime", () => {
	it("always shows seconds, never relative time", () => {
		const now = new Date(2026, 9, 1, 12, 0, 0);
		expect(formatStreamTime(local(2026, 9, 1, 11, 59, 7), now)).toBe(
			"Oct 1, 11:59:07",
		);
		expect(formatStreamTime(local(2025, 0, 4, 17, 2, 30), now)).toBe(
			"Jan 4, 2025, 17:02:30",
		);
	});
});

describe("formatListDate", () => {
	it("drops the year in the current year only", () => {
		expect(formatListDate(local(2026, 0, 24), NOW)).toBe("Jan 24");
		expect(formatListDate(local(2025, 0, 24), NOW)).toBe("Jan 24, 2025");
	});
});

describe("listTimeTitle", () => {
	it("names the local time with its zone, then the ISO instant", () => {
		const iso = local(2026, 0, 4, 17, 2, 30);
		const title = plain(listTimeTitle(iso));
		expect(title.startsWith("Jan 4, 2026, 5:02:30 PM ")).toBe(true);
		expect(title.endsWith(` · ${iso}`)).toBe(true);
	});
});

describe("formatRelativeTime", () => {
	it("uses the largest whole unit, in both directions", () => {
		const now = new Date(2026, 6, 1, 12, 0, 0);
		expect(formatRelativeTime(local(2026, 6, 4, 12), now)).toBe("in 3 days");
		expect(formatRelativeTime(local(2026, 6, 1, 10), now)).toBe("2 hours ago");
		expect(formatRelativeTime(local(2026, 6, 2, 12), now)).toBe("tomorrow");
	});
});

describe("formatDuration", () => {
	it("shows milliseconds below a second and tenths of a second above", () => {
		expect(formatDuration(139)).toBe("139 ms");
		expect(formatDuration(30_000)).toBe("30.0 s");
		expect(formatDuration(1_250)).toBe("1.3 s");
		expect(formatDuration(null)).toBe("—");
	});
});

describe("isPastDue", () => {
	it("is true only for a due date before now", () => {
		expect(isPastDue(local(2026, 8, 30), NOW)).toBe(true);
		expect(isPastDue(local(2026, 9, 2), NOW)).toBe(false);
		expect(isPastDue(null, NOW)).toBe(false);
	});
});

describe("status tones, attention and terminal states", () => {
	it("warns on states that need the reader and quiets deliberate ends", () => {
		expect(PAYMENT_INTENT_STATUS_TONES.REQUIRES_ACTION).toBe("warning");
		expect(PAYMENT_INTENT_STATUS_TONES.REQUIRES_CONFIRMATION).toBe("warning");
		expect(SUBSCRIPTION_STATUS_TONES.PAST_DUE).toBe("warning");
		expect(SUBSCRIPTION_STATUS_TONES.INCOMPLETE).toBe("warning");
		expect(DELIVERY_STATUS_TONES.RETRYING).toBe("warning");
		expect(SUBSCRIPTION_STATUS_TONES.PAUSED).toBe("warning");
		expect(PAYMENT_INTENT_STATUS_TONES.CANCELED).toBe("neutral");
		expect(SUBSCRIPTION_STATUS_TONES.CANCELED).toBe("neutral");
		expect(SUBSCRIPTION_STATUS_TONES.INCOMPLETE_EXPIRED).toBe("neutral");
		expect(SUBSCRIPTION_STATUS_TONES.UNPAID).toBe("negative");
		expect(DELIVERY_STATUS_TONES.FAILED).toBe("negative");
	});
});
