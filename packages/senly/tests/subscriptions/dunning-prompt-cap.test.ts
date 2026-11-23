import { PaymentIntentStatus } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { wasStkPromptSent } from "@/core/payments/attempts/attempt-rounds";
import {
	DEFAULT_DUNNING_CONFIG,
	MAX_DUNNING_PROMPTS_PER_DAY,
	planNextRetry,
	snapToWindow,
} from "@/core/subscriptions/retry-policy";
import type { PaymentAttemptRecord } from "@/core/types/context";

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
	const PROMPT_FLOW: PaymentAttemptRecord["flow"] = "PUSH_PROMPT";
	const sent = (
		status: PaymentIntentStatus,
		attempts: Array<{
			provider_reference: string | null;
			sent_at: Date | null;
		}>,
	) =>
		wasStkPromptSent(
			{
				listPaymentAttemptsForIntent: async () =>
					attempts.map((attempt) => ({
						...attempt,
						flow: PROMPT_FLOW,
						raw: {},
					})),
			},
			{ id: "pi_1", status },
		);
	const SENT_AT = new Date("2030-03-02T05:00:00.000Z");

	test("counts an intent whose prompt reached the provider", async () => {
		expect({
			failed: await sent(PaymentIntentStatus.FAILED, [
				{ provider_reference: "ws_CO_1", sent_at: SENT_AT },
			]),
			canceledWithoutReference: await sent(PaymentIntentStatus.CANCELED, [
				{ provider_reference: null, sent_at: SENT_AT },
			]),
			processing: await sent(PaymentIntentStatus.PROCESSING, []),
			succeeded: await sent(PaymentIntentStatus.SUCCEEDED, []),
		}).toEqual({
			failed: true,
			canceledWithoutReference: true,
			processing: true,
			succeeded: true,
		});
	});

	test("ignores an intent that failed, was canceled or went back before any prompt", async () => {
		expect({
			released: await sent(PaymentIntentStatus.FAILED, [
				{ provider_reference: null, sent_at: null },
			]),
			canceled: await sent(PaymentIntentStatus.CANCELED, []),
			requeued: await sent(PaymentIntentStatus.REQUIRES_CONFIRMATION, [
				{ provider_reference: null, sent_at: null },
			]),
		}).toEqual({ released: false, canceled: false, requeued: false });
	});
});
