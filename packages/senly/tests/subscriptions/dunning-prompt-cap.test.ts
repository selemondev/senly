import { PaymentIntentStatus } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { wasStkPromptSent } from "@/core/payments/initiation-attempt";
import {
	DEFAULT_DUNNING_CONFIG,
	MAX_DUNNING_PROMPTS_PER_DAY,
	planNextRetry,
	snapToWindow,
} from "@/core/subscriptions/retry-policy";

const ZONE = "Africa/Nairobi";
const INVOICE_ID = "6f1c1e0a-6b0e-4f0a-9d44-0a8d6c7e1b11";
const HOUR_MS = 60 * 60 * 1000;
const FIRST_FAILURE = new Date("2030-03-02T05:00:00.000Z");

const providerRetry = (input: { failedAt: Date; sentPrompts: Date[] }) =>
	planNextRetry({
		code: "provider_unavailable",
		attempt: 1,
		failedAt: input.failedAt,
		firstFailureAt: FIRST_FAILURE,
		zone: ZONE,
		invoiceId: INVOICE_ID,
		config: DEFAULT_DUNNING_CONFIG,
		sentPrompts: input.sentPrompts,
	});

const promptsAt = (...hoursAfterStart: number[]) =>
	hoursAfterStart.map(
		(hours) => new Date(FIRST_FAILURE.getTime() + hours * HOUR_MS),
	);

describe("per-day prompt cap in planNextRetry", () => {
	test("the daily cap is 3", () => {
		expect(MAX_DUNNING_PROMPTS_PER_DAY).toBe(3);
	});

	test("a provider failure retries an hour later while the day has room", () => {
		const failedAt = new Date(FIRST_FAILURE.getTime() + HOUR_MS);
		const plan = providerRetry({
			failedAt,
			sentPrompts: promptsAt(0, 1),
		});
		expect(plan.nextAttemptAt).toEqual(new Date(failedAt.getTime() + HOUR_MS));
	});

	test("the third prompt of a local day moves the next provider retry to the next day's first window instant", () => {
		const failedAt = new Date(FIRST_FAILURE.getTime() + 2 * HOUR_MS);
		const plan = providerRetry({
			failedAt,
			sentPrompts: promptsAt(0, 1, 2),
		});
		const nextDayOpening = snapToWindow(new Date("2030-03-02T21:00:00.000Z"), {
			zone: ZONE,
			invoiceId: INVOICE_ID,
			config: DEFAULT_DUNNING_CONFIG,
		});
		expect(nextDayOpening.toISOString()).toMatch(/^2030-03-03T05:/);
		expect(plan.retryClass).toBe("provider");
		expect(plan.nextAttemptAt).toEqual(nextDayOpening);
	});

	test("prompts sent on earlier local days do not count", () => {
		const failedAt = new Date("2030-03-03T05:00:00.000Z");
		const plan = providerRetry({
			failedAt,
			sentPrompts: [...promptsAt(0, 1, 2), failedAt],
		});
		expect(plan.nextAttemptAt).toEqual(new Date(failedAt.getTime() + HOUR_MS));
	});

	test("the local day, not the UTC day, decides which prompts count", () => {
		const failedAt = new Date("2030-03-03T05:00:00.000Z");
		const lateEveningUtc = [
			new Date("2030-03-02T21:10:00.000Z"),
			new Date("2030-03-02T21:20:00.000Z"),
			new Date("2030-03-02T21:30:00.000Z"),
		];
		const plan = providerRetry({
			failedAt,
			sentPrompts: lateEveningUtc,
		});
		expect(plan.nextAttemptAt?.getTime()).toBeGreaterThan(
			new Date("2030-03-03T21:00:00.000Z").getTime(),
		);
	});

	test("a full last day schedules no further prompt instead of exceeding the cap", () => {
		const episodeEnd = new Date(FIRST_FAILURE.getTime() + 16 * 86_400_000);
		const failedAt = new Date("2030-03-17T08:00:00.000Z");
		const plan = providerRetry({
			failedAt,
			sentPrompts: [
				new Date("2030-03-17T05:00:00.000Z"),
				new Date("2030-03-17T06:00:00.000Z"),
				failedAt,
			],
		});
		expect(plan.episodeEnd).toEqual(episodeEnd);
		expect(plan.nextAttemptAt).toBeNull();
	});

	test("the cap applies to every retry class, not only provider failures", () => {
		const failedAt = new Date("2030-03-02T07:00:00.000Z");
		const plan = planNextRetry({
			code: "customer_unreachable",
			attempt: 1,
			failedAt,
			firstFailureAt: FIRST_FAILURE,
			zone: ZONE,
			invoiceId: INVOICE_ID,
			config: DEFAULT_DUNNING_CONFIG,
			sentPrompts: promptsAt(0, 1, 2),
		});
		expect(plan.nextAttemptAt?.toISOString()).toMatch(/^2030-03-03T05:/);
	});

	test("planning without a prompt history keeps the old hourly retry", () => {
		const failedAt = new Date(FIRST_FAILURE.getTime() + 2 * HOUR_MS);
		expect(providerRetry({ failedAt, sentPrompts: [] }).nextAttemptAt).toEqual(
			new Date(failedAt.getTime() + HOUR_MS),
		);
	});
});

describe("wasStkPromptSent", () => {
	const intent = (
		status: PaymentIntentStatus,
		providerTransactionId: string | null,
	): Parameters<typeof wasStkPromptSent>[0] => ({
		status,
		provider_transaction_id: providerTransactionId,
		provider_metadata: null,
	});

	test("counts an intent that reached the provider", () => {
		expect(
			wasStkPromptSent(intent(PaymentIntentStatus.FAILED, "ws_CO_1")),
		).toBe(true);
		expect(wasStkPromptSent(intent(PaymentIntentStatus.PROCESSING, null))).toBe(
			true,
		);
		expect(
			wasStkPromptSent(intent(PaymentIntentStatus.SUCCEEDED, "ws_CO_2")),
		).toBe(true);
	});

	test("ignores an intent that failed or was canceled before any prompt", () => {
		expect(wasStkPromptSent(intent(PaymentIntentStatus.FAILED, null))).toBe(
			false,
		);
		expect(wasStkPromptSent(intent(PaymentIntentStatus.CANCELED, null))).toBe(
			false,
		);
		expect(
			wasStkPromptSent(intent(PaymentIntentStatus.REQUIRES_CONFIRMATION, null)),
		).toBe(false);
	});
});
