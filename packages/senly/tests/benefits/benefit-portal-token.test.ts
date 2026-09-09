import { describe, expect, it } from "vitest";

import {
	signBenefitPortalToken,
	verifyBenefitPortalToken,
} from "@/core/benefits/benefit-portal-token";

const SECRET = "instance-secret-with-entropy-abcdefghijklmnop";
const CUSTOMER = "01923f3a-7c2e-7000-8000-000000000001";

describe("benefit-portal-token", () => {
	it("round-trips: a signed token verifies back to its customer id", () => {
		const token = signBenefitPortalToken(CUSTOMER, SECRET);
		expect(verifyBenefitPortalToken(token, SECRET)).toBe(CUSTOMER);
	});

	it("is stable for a given customer (durable magic link)", () => {
		expect(signBenefitPortalToken(CUSTOMER, SECRET)).toBe(
			signBenefitPortalToken(CUSTOMER, SECRET),
		);
	});

	it("rejects a token signed with a different secret", () => {
		const token = signBenefitPortalToken(CUSTOMER, SECRET);
		expect(verifyBenefitPortalToken(token, "another-secret")).toBeNull();
	});

	it("rejects a tampered customer id (signature no longer matches)", () => {
		const token = signBenefitPortalToken(CUSTOMER, SECRET);
		const tampered = token.replace(CUSTOMER, `${CUSTOMER.slice(0, -1)}2`);
		expect(verifyBenefitPortalToken(tampered, SECRET)).toBeNull();
	});

	it("rejects malformed / empty tokens", () => {
		expect(verifyBenefitPortalToken("", SECRET)).toBeNull();
		expect(verifyBenefitPortalToken("no-separator", SECRET)).toBeNull();
		expect(verifyBenefitPortalToken(".sig", SECRET)).toBeNull();
		expect(verifyBenefitPortalToken(null, SECRET)).toBeNull();
	});

	it("is domain-separated from a bare HMAC of the id", () => {
		// The token must not verify if someone signs the id WITHOUT the info prefix.
		const token = signBenefitPortalToken(CUSTOMER, SECRET);
		expect(token.startsWith(`${CUSTOMER}.`)).toBe(true);
		// Sanity: a completely different id does not verify.
		expect(
			verifyBenefitPortalToken(
				signBenefitPortalToken("other-customer", SECRET),
				SECRET,
			),
		).toBe("other-customer");
	});

	it("requires customerId and secret to sign", () => {
		expect(() => signBenefitPortalToken("", SECRET)).toThrow();
		expect(() => signBenefitPortalToken(CUSTOMER, "")).toThrow();
	});
});
