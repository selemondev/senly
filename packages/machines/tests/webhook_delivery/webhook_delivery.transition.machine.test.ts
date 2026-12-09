import { ApiError } from "@senly/errors";
import { WebHookStatus } from "@senly/shared";
import { describe, expect, it } from "vitest";

import type { WebhookDeliveryEvent } from "../../src/webhook_delivery/webhook_delivery.machine.js";
import {
	canTransitionWebhookDelivery,
	transitionWebhookDelivery,
	webhookDeliveryLifecycle,
} from "../../src/webhook_delivery/webhook_delivery.transition.machine.js";

const { PENDING, PROCESSING, SUCCEEDED, FAILED, RETRYING } = WebHookStatus;

describe("transitionWebhookDelivery", () => {
	it("claims a queued or retrying delivery", () => {
		expect(transitionWebhookDelivery(PENDING, { type: "CLAIM" })).toBe(
			PROCESSING,
		);
		expect(transitionWebhookDelivery(RETRYING, { type: "CLAIM" })).toBe(
			PROCESSING,
		);
	});

	it("records a 2xx response as SUCCEEDED", () => {
		expect(transitionWebhookDelivery(PROCESSING, { type: "SUCCEED" })).toBe(
			SUCCEEDED,
		);
	});

	it("schedules a retryable failed attempt and fails a non-retryable one", () => {
		expect(
			transitionWebhookDelivery(PROCESSING, {
				type: "ATTEMPT_FAILED",
				retryable: true,
				attemptsExhausted: false,
			}),
		).toBe(RETRYING);
		expect(
			transitionWebhookDelivery(PROCESSING, {
				type: "ATTEMPT_FAILED",
				retryable: false,
				attemptsExhausted: false,
			}),
		).toBe(FAILED);
	});

	it("fails a retryable attempt that used the last attempt", () => {
		expect(
			transitionWebhookDelivery(PROCESSING, {
				type: "ATTEMPT_FAILED",
				retryable: true,
				attemptsExhausted: true,
			}),
		).toBe(FAILED);
	});

	it("settles a failed job to RETRYING while attempts remain and FAILED once they run out", () => {
		for (const status of [PENDING, PROCESSING, RETRYING]) {
			expect(
				transitionWebhookDelivery(status, {
					type: "JOB_FAILED",
					attemptsExhausted: false,
				}),
			).toBe(RETRYING);
			expect(
				transitionWebhookDelivery(status, {
					type: "JOB_FAILED",
					attemptsExhausted: true,
				}),
			).toBe(FAILED);
		}
	});

	it("returns a stale PROCESSING delivery to PENDING", () => {
		expect(
			transitionWebhookDelivery(PROCESSING, { type: "RECOVER_STALE" }),
		).toBe(PENDING);
	});

	it("keeps the status of a delivery held back by a throttled endpoint", () => {
		expect(transitionWebhookDelivery(PENDING, { type: "THROTTLE" })).toBe(
			PENDING,
		);
		expect(transitionWebhookDelivery(RETRYING, { type: "THROTTLE" })).toBe(
			RETRYING,
		);
	});

	it("fails a queued delivery whose endpoint is disabled or deleted", () => {
		expect(
			transitionWebhookDelivery(PENDING, { type: "ENDPOINT_INACTIVE" }),
		).toBe(FAILED);
		expect(
			transitionWebhookDelivery(RETRYING, { type: "ENDPOINT_INACTIVE" }),
		).toBe(FAILED);
	});

	it("replays every delivery that is not being sent", () => {
		for (const status of [PENDING, SUCCEEDED, FAILED, RETRYING]) {
			expect(transitionWebhookDelivery(status, { type: "REPLAY" })).toBe(
				PENDING,
			);
		}
	});

	it("refuses to replay a delivery being sent with a 409", () => {
		try {
			transitionWebhookDelivery(PROCESSING, { type: "REPLAY" });
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (error instanceof ApiError) {
				expect(error.errorCode).toBe("INVALID_STATUS_TRANSITION");
				expect(error.statusCode).toBe(409);
			}
		}
	});

	it("throws INVALID_STATUS for an unknown status", () => {
		try {
			// SAFETY: intentionally passing an invalid status value to verify the runtime INVALID_STATUS guard.
			transitionWebhookDelivery("bogus" as WebHookStatus, { type: "CLAIM" });
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (error instanceof ApiError) {
				expect(error.errorCode).toBe("INVALID_STATUS");
			}
		}
	});
});

describe("webhookDeliveryLifecycle.sources", () => {
	const sourceCases: readonly [WebhookDeliveryEvent, WebHookStatus[]][] = [
		[{ type: "CLAIM" }, [PENDING, RETRYING]],
		[{ type: "SUCCEED" }, [PROCESSING]],
		[
			{ type: "ATTEMPT_FAILED", retryable: true, attemptsExhausted: false },
			[PROCESSING],
		],
		[
			{ type: "ATTEMPT_FAILED", retryable: true, attemptsExhausted: true },
			[PROCESSING],
		],
		[
			{ type: "JOB_FAILED", attemptsExhausted: false },
			[PENDING, PROCESSING, RETRYING],
		],
		[
			{ type: "JOB_FAILED", attemptsExhausted: true },
			[PENDING, PROCESSING, RETRYING],
		],
		[{ type: "RECOVER_STALE" }, [PROCESSING]],
		[{ type: "THROTTLE" }, [PENDING, RETRYING]],
		[{ type: "ENDPOINT_INACTIVE" }, [PENDING, RETRYING]],
		[{ type: "REPLAY" }, [PENDING, SUCCEEDED, FAILED, RETRYING]],
	];

	it.each(sourceCases)("%o is allowed from %o", (event, sources) => {
		expect(webhookDeliveryLifecycle.sources(event)).toEqual(sources);
	});

	it("moves every source of one event to the same status", () => {
		const singleTargetEvents: readonly WebhookDeliveryEvent[] = [
			{ type: "JOB_FAILED", attemptsExhausted: false },
			{ type: "JOB_FAILED", attemptsExhausted: true },
			{ type: "ENDPOINT_INACTIVE" },
			{ type: "REPLAY" },
			{ type: "CLAIM" },
		];
		for (const event of singleTargetEvents) {
			const targets = new Set(
				webhookDeliveryLifecycle
					.sources(event)
					.map((status) => transitionWebhookDelivery(status, event)),
			);
			expect(targets.size).toBe(1);
		}
	});
});

describe("canTransitionWebhookDelivery", () => {
	it("allows replay of a SUCCEEDED delivery and refuses it while PROCESSING", () => {
		expect(canTransitionWebhookDelivery(SUCCEEDED, { type: "REPLAY" })).toBe(
			true,
		);
		expect(canTransitionWebhookDelivery(PROCESSING, { type: "REPLAY" })).toBe(
			false,
		);
	});

	it("refuses to claim a finished delivery", () => {
		expect(canTransitionWebhookDelivery(SUCCEEDED, { type: "CLAIM" })).toBe(
			false,
		);
		expect(canTransitionWebhookDelivery(FAILED, { type: "CLAIM" })).toBe(false);
	});
});
