import { InvalidDunningConfigError } from "@senly/errors";
import { describe, expect, test } from "vitest";

import { initSenly } from "@/core/init/base";
import { resolveDunningConfig } from "@/core/subscriptions/retry-policy";
import type { SenlyOptions } from "@/core/types/init";
import { partialFake } from "@/test-support/partial-fake";

type DunningInput = NonNullable<SenlyOptions["dunning"]>;

const neverInit = () => new Promise<never>(() => {});

const startWith = (dunning?: DunningInput) =>
	initSenly(
		partialFake<SenlyOptions>({ version: "2026-11-26", dunning }),
		neverInit,
	);

const range = (count: number, from: number): number[] =>
	Array.from({ length: count }, (_, index) => from + index);

type Case = {
	field: string;
	label: string;
	input: DunningInput;
};

const refused: Case[] = [
	{
		field: "retryDelaysDays",
		label: "no delays",
		input: { retryDelaysDays: [] },
	},
	{
		field: "retryDelaysDays",
		label: "9 delays",
		input: { retryDelaysDays: range(9, 1) },
	},
	{
		field: "retryDelaysDays",
		label: "a 0-day delay",
		input: { retryDelaysDays: [0] },
	},
	{
		field: "retryDelaysDays",
		label: "a 31-day delay",
		input: { retryDelaysDays: [1, 31] },
	},
	{
		field: "retryDelaysDays",
		label: "a fractional delay",
		input: { retryDelaysDays: [1.5] },
	},
	{
		field: "retryHours.start",
		label: "start -1",
		input: { retryHours: { start: -1, end: 20 } },
	},
	{
		field: "retryHours.start",
		label: "start 25",
		input: { retryHours: { start: 25, end: 24 } },
	},
	{
		field: "retryHours.start",
		label: "start 8.5",
		input: { retryHours: { start: 8.5, end: 20 } },
	},
	{
		field: "retryHours.end",
		label: "end 25",
		input: { retryHours: { start: 8, end: 25 } },
	},
	{
		field: "retryHours.end",
		label: "end 0",
		input: { retryHours: { start: 0, end: 0 } },
	},
	{
		field: "retryHours.end",
		label: "end equal to start",
		input: { retryHours: { start: 8, end: 8 } },
	},
	{
		field: "retryHours.end",
		label: "end before start",
		input: { retryHours: { start: 20, end: 8 } },
	},
	{
		field: "retryHours.end",
		label: "start 24 with end 24",
		input: { retryHours: { start: 24, end: 24 } },
	},
	{ field: "spreadMinutes", label: "-1 minutes", input: { spreadMinutes: -1 } },
	{
		field: "spreadMinutes",
		label: "721 minutes in the default 12-hour window",
		input: { spreadMinutes: 721 },
	},
	{
		field: "spreadMinutes",
		label: "61 minutes in a 1-hour window",
		input: { retryHours: { start: 8, end: 9 }, spreadMinutes: 61 },
	},
	{
		field: "spreadMinutes",
		label: "a fractional spread",
		input: { spreadMinutes: 0.5 },
	},
	{
		field: "paydayWindow.fromDay",
		label: "fromDay 0",
		input: { paydayWindow: { fromDay: 0, toDay: 5 } },
	},
	{
		field: "paydayWindow.fromDay",
		label: "fromDay 32",
		input: { paydayWindow: { fromDay: 32, toDay: 5 } },
	},
	{
		field: "paydayWindow.toDay",
		label: "toDay 0",
		input: { paydayWindow: { fromDay: 25, toDay: 0 } },
	},
	{
		field: "paydayWindow.toDay",
		label: "toDay 32",
		input: { paydayWindow: { fromDay: 25, toDay: 32 } },
	},
	{
		field: "emails.retryUpcoming.leadHours",
		label: "leadHours 0",
		input: { emails: { retryUpcoming: { leadHours: 0 } } },
	},
	{
		field: "emails.retryUpcoming.leadHours",
		label: "leadHours 169",
		input: { emails: { retryUpcoming: { leadHours: 169 } } },
	},
	{
		field: "invoiceReminders.offsetsDays",
		label: "no offsets",
		input: {
			invoiceReminders: { offsetsDays: [], uncollectibleAfterDays: 90 },
		},
	},
	{
		field: "invoiceReminders.offsetsDays",
		label: "11 offsets",
		input: {
			invoiceReminders: {
				offsetsDays: range(11, -3),
				uncollectibleAfterDays: 90,
			},
		},
	},
	{
		field: "invoiceReminders.offsetsDays",
		label: "an offset of -31",
		input: {
			invoiceReminders: { offsetsDays: [-31, 0], uncollectibleAfterDays: 90 },
		},
	},
	{
		field: "invoiceReminders.offsetsDays",
		label: "an offset of 31",
		input: {
			invoiceReminders: { offsetsDays: [0, 31], uncollectibleAfterDays: 90 },
		},
	},
	{
		field: "invoiceReminders.offsetsDays",
		label: "a repeated offset",
		input: {
			invoiceReminders: { offsetsDays: [0, 0], uncollectibleAfterDays: 90 },
		},
	},
	{
		field: "invoiceReminders.offsetsDays",
		label: "descending offsets",
		input: {
			invoiceReminders: { offsetsDays: [3, 0], uncollectibleAfterDays: 90 },
		},
	},
	{
		field: "invoiceReminders.offsetsDays",
		label: "a fractional offset",
		input: {
			invoiceReminders: { offsetsDays: [0.5], uncollectibleAfterDays: 90 },
		},
	},
	{
		field: "invoiceReminders.uncollectibleAfterDays",
		label: "a value equal to the last offset",
		input: {
			invoiceReminders: { offsetsDays: [-3, 0, 3], uncollectibleAfterDays: 3 },
		},
	},
	{
		field: "invoiceReminders.uncollectibleAfterDays",
		label: "a value below the last offset",
		input: {
			invoiceReminders: { offsetsDays: [-3, 0, 3], uncollectibleAfterDays: 0 },
		},
	},
	{
		field: "invoiceReminders.uncollectibleAfterDays",
		label: "91 days",
		input: {
			invoiceReminders: { offsetsDays: [-3, 0, 3], uncollectibleAfterDays: 91 },
		},
	},
	{
		field: "invoiceReminders.uncollectibleAfterDays",
		label: "a fractional value",
		input: {
			invoiceReminders: {
				offsetsDays: [-3, 0, 3],
				uncollectibleAfterDays: 7.5,
			},
		},
	},
];

const accepted: { label: string; input: DunningInput }[] = [
	{ label: "retryDelaysDays [1]", input: { retryDelaysDays: [1] } },
	{ label: "retryDelaysDays [30]", input: { retryDelaysDays: [30] } },
	{ label: "8 retryDelaysDays", input: { retryDelaysDays: range(8, 1) } },
	{
		label: "retryHours 0 to 1",
		input: { retryHours: { start: 0, end: 1 }, spreadMinutes: 60 },
	},
	{
		label: "retryHours 0 to 24 with 1440 spread minutes",
		input: { retryHours: { start: 0, end: 24 }, spreadMinutes: 1440 },
	},
	{
		label: "retryHours 23 to 24",
		input: { retryHours: { start: 23, end: 24 }, spreadMinutes: 60 },
	},
	{ label: "spreadMinutes 0", input: { spreadMinutes: 0 } },
	{
		label: "spreadMinutes 720 in the default window",
		input: { spreadMinutes: 720 },
	},
	{
		label: "spreadMinutes 60 in a 1-hour window",
		input: { retryHours: { start: 8, end: 9 }, spreadMinutes: 60 },
	},
	{
		label: "paydayWindow 1 to 1",
		input: { paydayWindow: { fromDay: 1, toDay: 1 } },
	},
	{
		label: "paydayWindow 31 to 31",
		input: { paydayWindow: { fromDay: 31, toDay: 31 } },
	},
	{ label: "paydayWindow false", input: { paydayWindow: false } },
	{
		label: "leadHours 1",
		input: { emails: { retryUpcoming: { leadHours: 1 } } },
	},
	{
		label: "leadHours 168",
		input: { emails: { retryUpcoming: { leadHours: 168 } } },
	},
	{ label: "retryUpcoming off", input: { emails: { retryUpcoming: false } } },
	{
		label: "one offset of -30",
		input: {
			invoiceReminders: { offsetsDays: [-30], uncollectibleAfterDays: 1 },
		},
	},
	{
		label: "one offset of 30",
		input: {
			invoiceReminders: { offsetsDays: [30], uncollectibleAfterDays: 31 },
		},
	},
	{
		label: "10 ascending offsets",
		input: {
			invoiceReminders: {
				offsetsDays: range(10, -3),
				uncollectibleAfterDays: 7,
			},
		},
	},
	{
		label: "uncollectibleAfterDays one day after the last offset",
		input: {
			invoiceReminders: { offsetsDays: [-3, 0, 3], uncollectibleAfterDays: 4 },
		},
	},
	{
		label: "uncollectibleAfterDays 90",
		input: {
			invoiceReminders: { offsetsDays: [-3, 0, 3], uncollectibleAfterDays: 90 },
		},
	},
];

describe("dunning settings just outside their range stop startup", () => {
	test.each(refused)(
		"$field refuses $label with INVALID_DUNNING_CONFIG",
		({ field, input }) => {
			let thrown: unknown;
			try {
				startWith(input);
			} catch (error) {
				thrown = error;
			}
			expect(thrown).toBeInstanceOf(InvalidDunningConfigError);
			expect(thrown).toMatchObject({
				errorCode: "INVALID_DUNNING_CONFIG",
				statusCode: 500,
				context: { field },
			});
			expect(thrown).toMatchObject({
				message: expect.stringContaining(`dunning.${field} is out of range`),
				context: { allowed: expect.any(String) },
			});
		},
	);

	test("retryDelaysDays [0] refuses with the allowed range in the message", () => {
		expect(() => startWith({ retryDelaysDays: [0] })).toThrow(
			"dunning.retryDelaysDays is out of range. Set it to 1 to 8 whole-day delays, each from 1 to 30",
		);
	});

	test("a spread above the window names the maximum for that window", () => {
		expect(() =>
			startWith({ retryHours: { start: 8, end: 9 }, spreadMinutes: 61 }),
		).toThrow("whole minutes from 0 to 60");
	});

	test("an uncollectible day at the last offset names that offset", () => {
		expect(() =>
			startWith({
				invoiceReminders: {
					offsetsDays: [-3, 0, 3],
					uncollectibleAfterDays: 3,
				},
			}),
		).toThrow("a whole number greater than 3 and at most 90");
	});
});

describe("dunning settings on their boundary start the server", () => {
	test.each(accepted)("$label passes dunning validation", ({ input }) => {
		expect(() => startWith(input)).toThrow("Database is required");
	});

	test("no dunning settings pass dunning validation", () => {
		expect(() => startWith()).toThrow("Database is required");
	});
});

describe("invoice reminder settings fill a missing field with its default", () => {
	test("reminder days alone keep the 7-day uncollectible cutoff", () => {
		expect(
			resolveDunningConfig({ invoiceReminders: { offsetsDays: [-1, 0] } })
				.invoiceReminders,
		).toEqual({ offsetsDays: [-1, 0], uncollectibleAfterDays: 7 });
	});

	test("a cutoff alone keeps the default reminder days", () => {
		expect(
			resolveDunningConfig({ invoiceReminders: { uncollectibleAfterDays: 10 } })
				.invoiceReminders,
		).toEqual({ offsetsDays: [-3, 0, 3], uncollectibleAfterDays: 10 });
	});
});
