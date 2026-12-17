import { ApiError } from "@senly/errors";
import { describe, expect, test } from "vitest";

import { errorResponse } from "@/core/api/error-response";

describe("published error codes in API version 2026-11-26", () => {
	test("serves a refund balance refusal under REFUND_PROVIDER_BALANCE_INSUFFICIENT with its guidance", () => {
		const { status, body } = errorResponse(
			new ApiError(
				"The provider utility account held KES 10 when it was last read at 2026-11-23T10:00:00.000Z, which is less than the refund of KES 50",
				"REFUND_PROVIDER_BALANCE_INSUFFICIENT",
				409,
				{ account: "utility account", available_amount: 1_000 },
			),
			"req_refund",
		);

		expect(status).toBe(409);
		expect(body.error.code).toBe("REFUND_PROVIDER_BALANCE_INSUFFICIENT");
		expect(body.error).toHaveProperty("action");
		expect(body.error).toHaveProperty("agent");
	});

	test("serves a failed payment prompt under PAYMENT_PROMPT_FAILED", () => {
		const { body } = errorResponse(
			new ApiError(
				"Payment prompt initiation failed",
				"PAYMENT_PROMPT_FAILED",
				502,
			),
			"req_prompt",
		);

		expect(body.error.code).toBe("PAYMENT_PROMPT_FAILED");
	});

	test("omits operator guidance when omitGuidance is true", () => {
		const { body } = errorResponse(
			new ApiError(
				"Payment prompt initiation failed",
				"PAYMENT_PROMPT_FAILED",
				502,
			),
			"req_public",
			{ omitGuidance: true },
		);

		expect(body.error.code).toBe("PAYMENT_PROMPT_FAILED");
		expect(body.error).not.toHaveProperty("action");
		expect(body.error).not.toHaveProperty("agent");
	});
});
