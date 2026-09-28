/**
 * The checkout session lane's own decisions, pure: which lane code each SDK
 * refusal becomes.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	DOMAIN_ERROR_STATUS,
	toCheckoutSessionDomainError,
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

describe("toCheckoutSessionDomainError", () => {
	it("re-codes each checkout refusal, keeps the api's sentence and answers its status", () => {
		const cases: Array<[number, string, string, number]> = [
			[404, "CHECKOUT_SESSION_NOT_FOUND", "unknown_checkout_session", 404],
			[400, "SESSION_NOT_OPEN", "checkout_session_not_open", 409],
			[409, "IDEMPOTENCY_IN_PROGRESS", "checkout_create_in_progress", 409],
			[404, "CUSTOMER_NOT_FOUND", "invalid_input", 400],
			[404, "PRICE_NOT_FOUND", "invalid_input", 400],
			[400, "PRICE_NOT_ACTIVE", "invalid_input", 400],
			[400, "PRICE_TYPE_MISMATCH", "invalid_input", 400],
			[400, "IDEMPOTENCY_KEY_REUSE", "invalid_input", 400],
		];
		for (const [status, sdkCode, laneCode, answered] of cases) {
			const error = toCheckoutSessionDomainError(
				refusal(status, sdkCode, `sentence for ${sdkCode}`),
			);
			expect(error.code, sdkCode).toBe(laneCode);
			expect(error.message, sdkCode).toBe(`sentence for ${sdkCode}`);
			expect(DOMAIN_ERROR_STATUS[error.code], sdkCode).toBe(answered);
		}
	});

	it("leaves a failure it does not know to the shared translation", () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(
			toCheckoutSessionDomainError(new Error("connection reset")).code,
		).toBe("write_failed");
		expect(log).toHaveBeenCalledWith("studio domain lane: connection reset");
	});
});
