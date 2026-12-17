import { ApiError } from "@senly/errors";
import { BenefitGrantStatus } from "@senly/shared";
import { describe, expect, it } from "vitest";

import {
	canTransitionBenefitGrant,
	transitionBenefitGrant,
} from "../../src/benefit_grant/benefit_grant.transition.machine.js";

describe("transitionBenefitGrant", () => {
	it("returns the new status for valid transitions", () => {
		expect(
			transitionBenefitGrant(BenefitGrantStatus.PENDING, {
				type: "GRANT_SUCCEEDED",
			}),
		).toBe(BenefitGrantStatus.GRANTED);
		expect(
			transitionBenefitGrant(BenefitGrantStatus.PENDING, {
				type: "GRANT_FAILED",
			}),
		).toBe(BenefitGrantStatus.FAILED);
		expect(
			transitionBenefitGrant(BenefitGrantStatus.PENDING, { type: "REVOKE" }),
		).toBe(BenefitGrantStatus.REVOKED);
		expect(
			transitionBenefitGrant(BenefitGrantStatus.GRANTED, { type: "REVOKE" }),
		).toBe(BenefitGrantStatus.REVOKED);
		expect(
			transitionBenefitGrant(BenefitGrantStatus.FAILED, { type: "RETRY" }),
		).toBe(BenefitGrantStatus.PENDING);
		expect(
			transitionBenefitGrant(BenefitGrantStatus.FAILED, { type: "REVOKE" }),
		).toBe(BenefitGrantStatus.REVOKED);
		expect(
			transitionBenefitGrant(BenefitGrantStatus.REVOKED, { type: "REGRANT" }),
		).toBe(BenefitGrantStatus.PENDING);
	});

	it("throws BENEFIT_GRANT_ALREADY_GRANTED for GRANT_SUCCEEDED in GRANTED", () => {
		try {
			transitionBenefitGrant(BenefitGrantStatus.GRANTED, {
				type: "GRANT_SUCCEEDED",
			});
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (!(error instanceof ApiError)) throw error;
			expect(error.errorCode).toBe("BENEFIT_GRANT_ALREADY_GRANTED");
		}
	});

	it("throws BENEFIT_GRANT_ALREADY_REVOKED for REVOKE in REVOKED", () => {
		try {
			transitionBenefitGrant(BenefitGrantStatus.REVOKED, { type: "REVOKE" });
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (!(error instanceof ApiError)) throw error;
			expect(error.errorCode).toBe("BENEFIT_GRANT_ALREADY_REVOKED");
		}
	});

	it("throws BENEFIT_GRANT_NOT_FAILED for RETRY from non-FAILED", () => {
		try {
			transitionBenefitGrant(BenefitGrantStatus.PENDING, { type: "RETRY" });
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (!(error instanceof ApiError)) throw error;
			expect(error.errorCode).toBe("BENEFIT_GRANT_NOT_FAILED");
		}
		try {
			transitionBenefitGrant(BenefitGrantStatus.GRANTED, { type: "RETRY" });
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (!(error instanceof ApiError)) throw error;
			expect(error.errorCode).toBe("BENEFIT_GRANT_NOT_FAILED");
		}
	});

	it("throws BENEFIT_GRANT_NOT_REVOKED for REGRANT from non-REVOKED", () => {
		try {
			transitionBenefitGrant(BenefitGrantStatus.PENDING, { type: "REGRANT" });
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (!(error instanceof ApiError)) throw error;
			expect(error.errorCode).toBe("BENEFIT_GRANT_NOT_REVOKED");
		}
		try {
			transitionBenefitGrant(BenefitGrantStatus.GRANTED, { type: "REGRANT" });
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (!(error instanceof ApiError)) throw error;
			expect(error.errorCode).toBe("BENEFIT_GRANT_NOT_REVOKED");
		}
	});

	it("throws INVALID_STATUS for an unknown status", () => {
		try {
			// SAFETY: intentionally passes an invalid status string to test the runtime INVALID_STATUS guard.
			transitionBenefitGrant("bogus" as BenefitGrantStatus, {
				type: "GRANT_SUCCEEDED",
			});
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (!(error instanceof ApiError)) throw error;
			expect(error.errorCode).toBe("INVALID_STATUS");
		}
	});
});

describe("canTransitionBenefitGrant", () => {
	it("returns true for valid transitions", () => {
		expect(
			canTransitionBenefitGrant(BenefitGrantStatus.PENDING, {
				type: "GRANT_SUCCEEDED",
			}),
		).toBe(true);
		expect(
			canTransitionBenefitGrant(BenefitGrantStatus.REVOKED, {
				type: "REGRANT",
			}),
		).toBe(true);
	});

	it("returns false for invalid transitions", () => {
		expect(
			canTransitionBenefitGrant(BenefitGrantStatus.GRANTED, { type: "RETRY" }),
		).toBe(false);
		expect(
			canTransitionBenefitGrant(BenefitGrantStatus.PENDING, {
				type: "REGRANT",
			}),
		).toBe(false);
	});
});
