/**
 * The subscription lane's own decisions, pure: which lane code each SDK
 * refusal becomes.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	DOMAIN_ERROR_STATUS,
	toSubscriptionDomainError,
} from "../src/lanes/domain/errors";

/** An `ApiError` as a callable rejects with it, one link deep. */
const refusal = (
	statusCode: number,
	errorCode: string,
	message: string,
): Error =>
	Object.assign(new Error(message), {
		name: "ENDPOINT_ERROR",
		cause: Object.assign(new Error(message), { statusCode, errorCode }),
	});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("toSubscriptionDomainError", () => {
	it("re-codes each subscription refusal, keeps the api's sentence and answers its status", () => {
		const cases: Array<[number, string, string, number]> = [
			[404, "SUBSCRIPTION_NOT_FOUND", "unknown_subscription", 404],
			[400, "INVALID_STATUS_TRANSITION", "subscription_status_changed", 409],
			[409, "INVALID_STATUS_TRANSITION", "subscription_status_changed", 409],
			[400, "SUBSCRIPTION_ALREADY_PAUSED", "subscription_status_changed", 409],
			[400, "SUBSCRIPTION_NOT_PAUSED", "subscription_status_changed", 409],
			[400, "SUBSCRIPTION_NOT_ACTIVE", "subscription_status_changed", 409],
			[
				400,
				"SUBSCRIPTION_ALREADY_CANCELED",
				"subscription_already_canceled",
				409,
			],
			[
				400,
				"PRORATION_CREDIT_NOT_SUPPORTED",
				"proration_credit_not_supported",
				400,
			],
			[400, "VALIDATION_ERROR", "invalid_input", 400],
		];
		for (const [status, sdkCode, laneCode, answered] of cases) {
			const error = toSubscriptionDomainError(
				refusal(status, sdkCode, `sentence for ${sdkCode}`),
			);
			expect(error.code, `${status} ${sdkCode}`).toBe(laneCode);
			expect(error.message, sdkCode).toBe(`sentence for ${sdkCode}`);
			expect(DOMAIN_ERROR_STATUS[error.code], sdkCode).toBe(answered);
		}
	});

	it("lets one call site read a code its own way", () => {
		expect(
			toSubscriptionDomainError(
				refusal(400, "SUBSCRIPTION_NOT_ACTIVE", "not active"),
				{ SUBSCRIPTION_NOT_ACTIVE: "invalid_input" },
			).code,
		).toBe("invalid_input");
	});

	it("leaves a refusal it does not know to the shared translation", () => {
		expect(
			toSubscriptionDomainError(
				refusal(404, "CUSTOMER_NOT_FOUND", "No customer found with id: 'x'"),
			).code,
		).toBe("unknown_customer");
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(toSubscriptionDomainError(new Error("connection reset")).code).toBe(
			"write_failed",
		);
		expect(log).toHaveBeenCalledWith("studio domain lane: connection reset");
	});
});
