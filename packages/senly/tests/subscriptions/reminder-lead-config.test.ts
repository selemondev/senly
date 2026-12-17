import { InvalidReminderLeadConfigError } from "@senly/errors";
import { describe, expect, test } from "vitest";

import { initSenly } from "@/core/init/base";
import type { SenlyOptions } from "@/core/types/init";
import { partialFake } from "@/test-support/partial-fake";

type Subscriptions = NonNullable<SenlyOptions["subscriptions"]>;

const neverInit = () => new Promise<never>(() => {});

const startWith = (subscriptions: Subscriptions) =>
	initSenly(
		partialFake<SenlyOptions>({ version: "2026-11-26", subscriptions }),
		neverInit,
	);

const refused: [string, Subscriptions][] = [
	["trialWillEndDays", { trialWillEndDays: 0 }],
	["trialWillEndDays", { trialWillEndDays: -1 }],
	["trialWillEndDays", { trialWillEndDays: Number.NaN }],
	["trialWillEndDays", { trialWillEndDays: 31 }],
	["trialWillEndDays", { trialWillEndDays: Number.POSITIVE_INFINITY }],
	["upcomingRenewalDays", { upcomingRenewalDays: 0 }],
	["upcomingRenewalDays", { upcomingRenewalDays: -1 }],
	["upcomingRenewalDays", { upcomingRenewalDays: Number.NaN }],
	["upcomingRenewalDays", { upcomingRenewalDays: 31 }],
];

const accepted: Subscriptions[] = [
	{ trialWillEndDays: 0.5 },
	{ trialWillEndDays: 30 },
	{ trialWillEndDays: 3 },
	{ upcomingRenewalDays: 0.5 },
	{ upcomingRenewalDays: 30 },
	{ upcomingRenewalDays: false },
	{},
];

describe("reminder lead days outside 0.5 to 30 stop startup", () => {
	test.each(refused)(
		"%s refuses %o with INVALID_REMINDER_LEAD_CONFIG",
		(field, input) => {
			let thrown: unknown;
			try {
				startWith(input);
			} catch (error) {
				thrown = error;
			}

			expect(thrown).toBeInstanceOf(InvalidReminderLeadConfigError);
			expect(thrown).toMatchObject({
				errorCode: "INVALID_REMINDER_LEAD_CONFIG",
				statusCode: 500,
				context: { field },
				message: expect.stringContaining(
					`subscriptions.${field} is out of range`,
				),
			});
			expect(thrown).toMatchObject({
				message: expect.stringContaining("from 0.5 to 30"),
			});
		},
	);

	test.each(accepted)("%o passes reminder validation", (input) => {
		expect(() => startWith(input)).toThrow("Database is required");
	});
});
