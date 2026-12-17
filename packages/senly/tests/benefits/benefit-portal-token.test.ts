import { describe, expect, it } from "vitest";

import {
	signBenefitPortalToken,
	verifyBenefitPortalToken,
} from "@/core/benefits/benefit-portal-token";

const SECRET = "instance-secret-with-entropy-abcdefghijklmnop";
const claims = {
	sessionId: "bps_01923f3a-7c2e-7000-8000-000000000001",
	expiresAt: 1_900_000_000,
};

describe("benefit-portal-token", () => {
	it("round-trips the session id and expiry", () => {
		const token = signBenefitPortalToken(claims, SECRET);
		expect(verifyBenefitPortalToken(token, SECRET)).toEqual(claims);
	});

	it("rejects a token signed with a different secret", () => {
		const token = signBenefitPortalToken(claims, SECRET);
		expect(verifyBenefitPortalToken(token, "another-secret")).toBeNull();
	});

	it("rejects a token whose expiry was extended", () => {
		const token = signBenefitPortalToken(claims, SECRET);
		const extended = token.replace(
			String(claims.expiresAt),
			String(claims.expiresAt + 86_400),
		);
		expect(verifyBenefitPortalToken(extended, SECRET)).toBeNull();
	});

	it("rejects a token whose session id was swapped", () => {
		const token = signBenefitPortalToken(claims, SECRET);
		const swapped = token.replace(
			claims.sessionId,
			"bps_01923f3a-7c2e-7000-8000-000000000002",
		);
		expect(verifyBenefitPortalToken(swapped, SECRET)).toBeNull();
	});

	it("rejects malformed and empty tokens", () => {
		expect(verifyBenefitPortalToken("", SECRET)).toBeNull();
		expect(verifyBenefitPortalToken("no-separator", SECRET)).toBeNull();
		expect(verifyBenefitPortalToken(".sig", SECRET)).toBeNull();
		expect(verifyBenefitPortalToken(null, SECRET)).toBeNull();
		expect(verifyBenefitPortalToken(undefined, SECRET)).toBeNull();
	});

	it("rejects a signature of the right length made of multi-byte characters", () => {
		const token = signBenefitPortalToken(claims, SECRET);
		const signature = token.slice(token.lastIndexOf(".") + 1);
		const forged = `${token.slice(0, token.lastIndexOf(".") + 1)}${"é".repeat(signature.length)}`;
		expect(verifyBenefitPortalToken(forged, SECRET)).toBeNull();
	});

	it("rejects the old stateless customer-id token", () => {
		expect(
			verifyBenefitPortalToken(
				"cus_01923f3a-7c2e-7000-8000-000000000001.5f0c2a7e3d1b4c8e5f0c2a7e3d1b4c8e5f0c2a7e3d1b4c8e5f0c2a7e3d1b4c8e",
				SECRET,
			),
		).toBeNull();
	});

	it("requires a session id, an expiry and a secret to sign", () => {
		expect(() =>
			signBenefitPortalToken({ ...claims, sessionId: "" }, SECRET),
		).toThrow();
		expect(() => signBenefitPortalToken(claims, "")).toThrow();
	});
});
