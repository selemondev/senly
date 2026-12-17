import { ApiError } from "@senly/errors";
import { RefundStatus } from "@senly/shared";
import { describe, expect, it } from "vitest";

import {
	canTransitionRefund,
	transitionRefund,
} from "../../src/refund/refund.transition.machine.js";

describe("transitionRefund", () => {
	it("returns the new status for valid transitions", () => {
		expect(transitionRefund(RefundStatus.PENDING, { type: "PROCESS" })).toBe(
			RefundStatus.PROCESSING,
		);
		expect(transitionRefund(RefundStatus.PENDING, { type: "CANCEL" })).toBe(
			RefundStatus.CANCELED,
		);
		expect(
			transitionRefund(RefundStatus.PROCESSING, { type: "REFUND_SUCCEEDED" }),
		).toBe(RefundStatus.SUCCEEDED);
		expect(
			transitionRefund(RefundStatus.PROCESSING, { type: "REFUND_FAILED" }),
		).toBe(RefundStatus.FAILED);
		expect(transitionRefund(RefundStatus.FAILED, { type: "RETRY" })).toBe(
			RefundStatus.PROCESSING,
		);
		expect(transitionRefund(RefundStatus.FAILED, { type: "CANCEL" })).toBe(
			RefundStatus.CANCELED,
		);
		expect(
			transitionRefund(RefundStatus.FAILED, { type: "REFUND_SUCCEEDED" }),
		).toBe(RefundStatus.SUCCEEDED);
	});

	it("throws REFUND_ALREADY_PROCESSING for PROCESS in PROCESSING", () => {
		try {
			transitionRefund(RefundStatus.PROCESSING, { type: "PROCESS" });
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (error instanceof ApiError) {
				expect(error.errorCode).toBe("REFUND_ALREADY_PROCESSING");
			}
		}
	});

	it("throws REFUND_ALREADY_SUCCEEDED for PROCESS in SUCCEEDED", () => {
		try {
			transitionRefund(RefundStatus.SUCCEEDED, { type: "PROCESS" });
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (error instanceof ApiError) {
				expect(error.errorCode).toBe("REFUND_ALREADY_SUCCEEDED");
			}
		}
	});

	it("throws REFUND_ALREADY_CANCELED for PROCESS in CANCELED", () => {
		try {
			transitionRefund(RefundStatus.CANCELED, { type: "PROCESS" });
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (error instanceof ApiError) {
				expect(error.errorCode).toBe("REFUND_ALREADY_CANCELED");
			}
		}
	});

	it("throws REFUND_NOT_PROCESSING for REFUND_SUCCEEDED/REFUND_FAILED in PENDING", () => {
		try {
			transitionRefund(RefundStatus.PENDING, { type: "REFUND_SUCCEEDED" });
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (error instanceof ApiError) {
				expect(error.errorCode).toBe("REFUND_NOT_PROCESSING");
			}
		}
		try {
			transitionRefund(RefundStatus.PENDING, { type: "REFUND_FAILED" });
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (error instanceof ApiError) {
				expect(error.errorCode).toBe("REFUND_NOT_PROCESSING");
			}
		}
	});

	it("throws REFUND_NOT_FAILED for RETRY in PENDING", () => {
		try {
			transitionRefund(RefundStatus.PENDING, { type: "RETRY" });
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (error instanceof ApiError) {
				expect(error.errorCode).toBe("REFUND_NOT_FAILED");
			}
		}
	});

	it("throws INVALID_STATUS for an unknown status", () => {
		try {
			// SAFETY: intentionally passing an invalid status value to verify the runtime INVALID_STATUS guard.
			transitionRefund("bogus" as RefundStatus, { type: "PROCESS" });
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (error instanceof ApiError) {
				expect(error.errorCode).toBe("INVALID_STATUS");
			}
		}
	});
});

describe("canTransitionRefund", () => {
	it("returns true for valid transitions", () => {
		expect(canTransitionRefund(RefundStatus.PENDING, { type: "PROCESS" })).toBe(
			true,
		);
		expect(canTransitionRefund(RefundStatus.FAILED, { type: "RETRY" })).toBe(
			true,
		);
	});

	it("returns false for invalid transitions", () => {
		expect(
			canTransitionRefund(RefundStatus.SUCCEEDED, { type: "PROCESS" }),
		).toBe(false);
		expect(canTransitionRefund(RefundStatus.PENDING, { type: "RETRY" })).toBe(
			false,
		);
	});
});
