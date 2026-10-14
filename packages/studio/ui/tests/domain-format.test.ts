import { describe, expect, it } from "vitest";

import {
	formatDuration,
	formatListDate,
	formatListTime,
	formatRelativeTime,
	isPastDue,
	listTimeTitle,
	shortId,
	statusTone,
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
		// Nothing to collapse: the tail would swallow the head.
		expect(shortId("pi_abc")).toBe("pi_abc");
		expect(shortId("short")).toBe("short");
		expect(shortId("")).toBe("");
	});
});

describe("statusTone", () => {
	it("reads a finished checkout session as positive and a lapsed one as neutral", () => {
		expect(statusTone("COMPLETE")).toBe("positive");
		expect(statusTone("EXPIRED")).toBe("neutral");
	});
});

/** Local wall-clock instant, so the cases hold in every machine timezone. */
const local = (
	y: number,
	m: number,
	d: number,
	h = 0,
	min = 0,
	s = 0,
): string => new Date(y, m, d, h, min, s).toISOString();
/** ICU puts a narrow no-break space before AM/PM; compare as plain text. */
const plain = (text: string): string => text.replace(/\u202f/g, " ");
const NOW = new Date(2026, 9, 1, 12, 0, 0);

describe("formatListTime", () => {
	it("shows month, day and time in the current year", () => {
		expect(plain(formatListTime(local(2026, 0, 4, 17, 2), NOW))).toBe(
			"Jan 4, 5:02 PM",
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
		// July: no IANA zone changes its clock in these days, so 3 days stays 72 hours.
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

describe("statusTone, attention and terminal states", () => {
	it("warns on states that need the reader and quiets deliberate ends", () => {
		for (const status of [
			"REQUIRES_ACTION",
			"REQUIRES_CONFIRMATION",
			"PAST_DUE",
			"INCOMPLETE",
			"RETRYING",
			"PAUSED",
		]) {
			expect(statusTone(status)).toBe("warning");
		}
		for (const status of ["CANCELED", "VOID", "DRAFT", "INCOMPLETE_EXPIRED"]) {
			expect(statusTone(status)).toBe("neutral");
		}
		expect(statusTone("UNCOLLECTIBLE")).toBe("negative");
		expect(statusTone("failed")).toBe("negative");
	});
});
