import { ApiError } from "@senly/errors";
import { BenefitFulfillmentStatus } from "@senly/shared";
import { describe, expect, it } from "vitest";

import {
	benefitFulfillmentLifecycle,
	canTransitionBenefitFulfillment,
	transitionBenefitFulfillment,
} from "../../src/benefit_fulfillment/benefit_fulfillment.transition.machine.js";

describe("transitionBenefitFulfillment", () => {
	it("returns the new status for valid transitions", () => {
		expect(
			transitionBenefitFulfillment(BenefitFulfillmentStatus.PENDING, {
				type: "DELIVER_SUCCEEDED",
			}),
		).toBe(BenefitFulfillmentStatus.DELIVERED);
		expect(
			transitionBenefitFulfillment(BenefitFulfillmentStatus.PENDING, {
				type: "DELIVER_FAILED",
			}),
		).toBe(BenefitFulfillmentStatus.FAILED);
		expect(
			transitionBenefitFulfillment(BenefitFulfillmentStatus.FAILED, {
				type: "RETRY",
			}),
		).toBe(BenefitFulfillmentStatus.PENDING);
		expect(
			transitionBenefitFulfillment(BenefitFulfillmentStatus.FAILED, {
				type: "DELIVER_SUCCEEDED",
			}),
		).toBe(BenefitFulfillmentStatus.DELIVERED);
		expect(
			transitionBenefitFulfillment(BenefitFulfillmentStatus.DELIVERED, {
				type: "REDELIVER",
			}),
		).toBe(BenefitFulfillmentStatus.PENDING);
	});

	it("keeps a delivered fulfillment delivered on RESEND", () => {
		expect(
			transitionBenefitFulfillment(BenefitFulfillmentStatus.DELIVERED, {
				type: "RESEND",
			}),
		).toBe(BenefitFulfillmentStatus.DELIVERED);
		expect(benefitFulfillmentLifecycle.sources({ type: "RESEND" })).toEqual([
			BenefitFulfillmentStatus.DELIVERED,
		]);
	});

	it("moves PENDING and FAILED to FAILED on every failure event", () => {
		for (const type of [
			"DELIVER_FAILED",
			"REVOKE_FAILED",
			"GIVE_UP",
		] as const) {
			expect(benefitFulfillmentLifecycle.sources({ type })).toEqual([
				BenefitFulfillmentStatus.PENDING,
				BenefitFulfillmentStatus.FAILED,
			]);
			expect(
				transitionBenefitFulfillment(BenefitFulfillmentStatus.FAILED, { type }),
			).toBe(BenefitFulfillmentStatus.FAILED);
		}
	});

	it("throws ALREADY_DELIVERED for DELIVER_FAILED in DELIVERED", () => {
		try {
			transitionBenefitFulfillment(BenefitFulfillmentStatus.DELIVERED, {
				type: "DELIVER_FAILED",
			});
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (!(error instanceof ApiError)) throw error;
			expect(error.errorCode).toBe("BENEFIT_FULFILLMENT_ALREADY_DELIVERED");
		}
	});

	it("throws ALREADY_DELIVERED for DELIVER_SUCCEEDED in DELIVERED", () => {
		try {
			transitionBenefitFulfillment(BenefitFulfillmentStatus.DELIVERED, {
				type: "DELIVER_SUCCEEDED",
			});
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (!(error instanceof ApiError)) throw error;
			expect(error.errorCode).toBe("BENEFIT_FULFILLMENT_ALREADY_DELIVERED");
		}
	});

	it("throws NOT_FAILED for RETRY in DELIVERED (must REDELIVER)", () => {
		try {
			transitionBenefitFulfillment(BenefitFulfillmentStatus.DELIVERED, {
				type: "RETRY",
			});
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (!(error instanceof ApiError)) throw error;
			expect(error.errorCode).toBe("BENEFIT_FULFILLMENT_NOT_FAILED");
		}
	});

	it("throws NOT_DELIVERED for REDELIVER in FAILED (must RETRY)", () => {
		try {
			transitionBenefitFulfillment(BenefitFulfillmentStatus.FAILED, {
				type: "REDELIVER",
			});
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (!(error instanceof ApiError)) throw error;
			expect(error.errorCode).toBe("BENEFIT_FULFILLMENT_NOT_DELIVERED");
		}
	});

	it("throws INVALID_STATUS for an unknown status", () => {
		try {
			// SAFETY: intentionally passes an invalid status string to test the runtime INVALID_STATUS guard.
			transitionBenefitFulfillment("NONSENSE" as BenefitFulfillmentStatus, {
				type: "DELIVER_SUCCEEDED",
			});
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (!(error instanceof ApiError)) throw error;
			expect(error.errorCode).toBe("INVALID_STATUS");
		}
	});
});

describe("canTransitionBenefitFulfillment", () => {
	it("is true for legal transitions and false for illegal ones", () => {
		expect(
			canTransitionBenefitFulfillment(BenefitFulfillmentStatus.PENDING, {
				type: "DELIVER_SUCCEEDED",
			}),
		).toBe(true);
		expect(
			canTransitionBenefitFulfillment(BenefitFulfillmentStatus.DELIVERED, {
				type: "DELIVER_FAILED",
			}),
		).toBe(false);
	});
});
