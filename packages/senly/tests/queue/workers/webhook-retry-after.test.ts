import { describe, expect, it } from "vitest";

import { parseRetryAfter } from "@/core/queue/workers/webhook-request";

const now = new Date("2026-11-11T10:00:00.000Z");
const DAY_MS = 86_400_000;

describe("parseRetryAfter", () => {
	it("reads delta-seconds as milliseconds", () => {
		expect(parseRetryAfter("120", now)).toBe(120_000);
		expect(parseRetryAfter("0", now)).toBe(0);
		expect(parseRetryAfter("  45  ", now)).toBe(45_000);
	});

	it("reads an HTTP-date as the time left from now", () => {
		expect(parseRetryAfter("Wed, 11 Nov 2026 10:05:00 GMT", now)).toBe(300_000);
	});

	it("reads an HTTP-date that already passed as no wait", () => {
		expect(parseRetryAfter("Wed, 11 Nov 2026 09:00:00 GMT", now)).toBe(0);
	});

	it("caps delta-seconds and HTTP-dates at 24 hours", () => {
		expect(parseRetryAfter("86400", now)).toBe(DAY_MS);
		expect(parseRetryAfter("86401", now)).toBe(DAY_MS);
		expect(parseRetryAfter("999999999", now)).toBe(DAY_MS);
		expect(parseRetryAfter("Thu, 12 Nov 2026 10:00:01 GMT", now)).toBe(DAY_MS);
		expect(parseRetryAfter("Fri, 11 Dec 2026 10:00:00 GMT", now)).toBe(DAY_MS);
	});

	it("takes a different cap when one is passed", () => {
		expect(parseRetryAfter("7200", now, 3600)).toBe(3_600_000);
	});

	it.each([
		["a missing header", null],
		["an empty value", ""],
		["whitespace", "   "],
		["words", "soon"],
		["an unparsable date", "Wed, 99 Foo 2026 10:00:00 GMT"],
	])("treats %s as no usable value", (_label, header) => {
		expect(parseRetryAfter(header, now)).toBeNull();
	});

	it.each([
		["a negative number", "-5"],
		["a fraction", "1.5"],
	])("treats %s as no usable value", (_label, header) => {
		expect(parseRetryAfter(header, now)).toBeNull();
	});
});
