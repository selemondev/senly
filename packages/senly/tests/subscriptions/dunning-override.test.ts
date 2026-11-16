import { InvalidDunningOverrideError } from "@senly/errors";
import { describe, expect, test } from "vitest";

import { dunningOverrideSchema } from "@/core/schemas/versions/2026-08-27/api/dunning-override.schema";
import { resolveInvoiceDunningState } from "@/core/subscriptions/dunning";
import {
	applyDunningOverride,
	DEFAULT_DUNNING_CONFIG,
	maxDunningAttempts,
	planNextRetry,
	resolveDunningConfig,
	validateDunningOverride,
} from "@/core/subscriptions/retry-policy";
import type { InternalAdapter } from "@/core/types/context";

const ZONE = "Africa/Nairobi";
const INVOICE_ID = "6f1c1e0a-6b0e-4f0a-9d44-0a8d6c7e1b11";
const FAILED_AT = new Date("2030-03-04T07:00:00.000Z");

const base = resolveDunningConfig({ retryDelaysDays: [1, 3, 5, 7] });

const adapterWith = (dunning: Parameters<typeof applyDunningOverride>[1]) =>
	// SAFETY: resolveInvoiceDunningState reads only findInvoiceDunningState.
	({
		findInvoiceDunningState: async () => ({
			dunning_started_at: FAILED_AT,
			dunning_reminded_attempt: null,
			billing_time_zone: ZONE,
			dunning,
		}),
	}) as unknown as InternalAdapter;

const nextPrompt = (config: typeof base) =>
	planNextRetry({
		code: "insufficient_funds",
		attempt: 1,
		failedAt: FAILED_AT,
		firstFailureAt: FAILED_AT,
		zone: ZONE,
		invoiceId: INVOICE_ID,
		config: { ...config, paydayWindow: false },
	}).nextAttemptAt;

describe("applyDunningOverride", () => {
	test("returns the instance config for a missing override", () => {
		expect(applyDunningOverride(base, null)).toBe(base);
		expect(applyDunningOverride(base, undefined)).toBe(base);
	});

	test("replaces only the fields the override sets", () => {
		const merged = applyDunningOverride(base, {
			retryDelaysDays: [2, 4, 8, 15, 30],
		});
		expect(merged.retryDelaysDays).toEqual([2, 4, 8, 15, 30]);
		expect(merged.retryHours).toEqual(base.retryHours);
		expect(merged.emails).toEqual(base.emails);
		expect(maxDunningAttempts(merged)).toBe(5);
	});

	test("merges nested email flags field by field", () => {
		const merged = applyDunningOverride(base, { emails: { unpaid: false } });
		expect(merged.emails).toEqual({ ...base.emails, unpaid: false });
	});

	test("lets paydayWindow false switch the instance payday window off", () => {
		expect(
			applyDunningOverride(DEFAULT_DUNNING_CONFIG, { paydayWindow: false })
				.paydayWindow,
		).toBe(false);
	});

	test("falls back to the instance config when the stored override no longer fits", () => {
		const narrowed = resolveDunningConfig({
			retryHours: { start: 0, end: 2 },
			spreadMinutes: 30,
		});
		expect(applyDunningOverride(narrowed, { spreadMinutes: 600 })).toBe(
			narrowed,
		);
	});

	test("keeps UNPAID as the end action unless the instance or the override sets one", () => {
		expect(base.endAction).toBe("UNPAID");
		expect(applyDunningOverride(base, { endAction: "CANCEL" }).endAction).toBe(
			"CANCEL",
		);
		const leavesPastDue = resolveDunningConfig({ endAction: "PAST_DUE" });
		expect(
			applyDunningOverride(leavesPastDue, { retryDelaysDays: [2, 4] })
				.endAction,
		).toBe("PAST_DUE");
	});
});

describe("validateDunningOverride", () => {
	test("accepts an override inside the instance ranges", () => {
		expect(() =>
			validateDunningOverride(base, { retryDelaysDays: [2, 6, 14, 30] }),
		).not.toThrow();
	});

	test("rejects a delay above 30 days with the field and allowed range", () => {
		expect.assertions(4);
		try {
			validateDunningOverride(base, { retryDelaysDays: [1, 31] });
		} catch (error) {
			expect(error).toBeInstanceOf(InvalidDunningOverrideError);
			const refusal = error as InvalidDunningOverrideError;
			expect(refusal.statusCode).toBe(400);
			expect(refusal.errorCode).toBe("INVALID_DUNNING_OVERRIDE");
			expect(refusal.context).toMatchObject({
				param: "dunning.retryDelaysDays",
				allowed: "1 to 8 whole-day delays, each from 1 to 30",
			});
		}
	});

	test("checks spreadMinutes against the merged retry hours", () => {
		expect(() =>
			validateDunningOverride(base, {
				retryHours: { start: 9, end: 10 },
				spreadMinutes: 90,
			}),
		).toThrow(InvalidDunningOverrideError);
		expect(() =>
			validateDunningOverride(base, {
				retryHours: { start: 9, end: 11 },
				spreadMinutes: 90,
			}),
		).not.toThrow();
	});

	test("rejects reminder offsets outside -30 to 30", () => {
		expect(() =>
			validateDunningOverride(base, {
				invoiceReminders: { offsetsDays: [-31, 0], uncollectibleAfterDays: 7 },
			}),
		).toThrow(InvalidDunningOverrideError);
	});
});

describe("dunningOverrideSchema", () => {
	test("accepts a partial override", () => {
		expect(
			dunningOverrideSchema.safeParse({ retryDelaysDays: [2, 5] }).success,
		).toBe(true);
	});

	test("rejects an unknown field", () => {
		expect(dunningOverrideSchema.safeParse({ retries: [1] }).success).toBe(
			false,
		);
	});

	test("accepts the three end actions and rejects any other", () => {
		for (const endAction of ["UNPAID", "CANCEL", "PAST_DUE"]) {
			expect(dunningOverrideSchema.safeParse({ endAction }).success).toBe(true);
		}
		expect(dunningOverrideSchema.safeParse({ endAction: "VOID" }).success).toBe(
			false,
		);
	});
});

describe("per-invoice dunning schedule", () => {
	const policy = { config: base, defaultTimeZone: ZONE };

	test("an invoice without an override keeps the instance schedule", async () => {
		const state = await resolveInvoiceDunningState(
			adapterWith(null),
			INVOICE_ID,
			policy,
		);
		expect(state.config).toBe(base);
	});

	test("two subscriptions with two schedules get different next prompt times after the same failure", async () => {
		const small = await resolveInvoiceDunningState(
			adapterWith({ retryDelaysDays: [1, 2] }),
			INVOICE_ID,
			policy,
		);
		const large = await resolveInvoiceDunningState(
			adapterWith({ retryDelaysDays: [5, 10, 15, 30] }),
			INVOICE_ID,
			policy,
		);
		const smallAt = nextPrompt(small.config);
		const largeAt = nextPrompt(large.config);
		expect(smallAt).not.toBeNull();
		expect(largeAt).not.toBeNull();
		expect(largeAt!.getTime() - smallAt!.getTime()).toBeGreaterThanOrEqual(
			3 * 24 * 60 * 60 * 1000,
		);
		expect(maxDunningAttempts(small.config)).toBe(2);
		expect(maxDunningAttempts(large.config)).toBe(4);
	});
});
