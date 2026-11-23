import { ApiError } from "@senly/errors";
import { describe, expect, test } from "vitest";

import { errorResponse } from "@/core/api/error-response";

describe("error codes renamed after API version 2026-08-27", () => {
	test("serves a refund balance refusal under its published code with its guidance", () => {
		const { status, body } = errorResponse(
			new ApiError(
				"The M-PESA utility account held KES 10 when it was last read at 2026-11-23T10:00:00.000Z, which is less than the refund of KES 50",
				"REFUND_PROVIDER_BALANCE_INSUFFICIENT",
				409,
				{ account: "utility account", available_amount: 1_000 },
			),
			"req_refund",
		);

		expect(status).toBe(409);
		expect(body.error.code).toBe("REFUND_MPESA_BALANCE_INSUFFICIENT");
		expect(body.error).toHaveProperty("action");
		expect(body.error).toHaveProperty("agent");
	});

	test("serves a failed payment prompt under its published code", () => {
		const { body } = errorResponse(
			new ApiError("STK push initiation failed", "PAYMENT_PROMPT_FAILED", 502),
			"req_prompt",
		);

		expect(body.error.code).toBe("STK_PUSH_FAILED");
	});
});
