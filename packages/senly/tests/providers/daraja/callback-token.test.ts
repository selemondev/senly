import { describe, expect, it } from "vitest";

import {
	checkStkCallbackToken,
	extractStkCheckoutRequestId,
	isStkCallbackBody,
	signCallbackToken,
	verifyCallbackToken,
} from "@/core/providers/daraja/callback-token";

const SECRET = "test-callback-secret";

const stkBody = () => ({
	Body: { stkCallback: { CheckoutRequestID: "ws_CO_1", ResultCode: 0 } },
});

describe("callback token (per-transaction defense-in-depth)", () => {
	it("round-trips: a signed token verifies to its intent id", () => {
		const token = signCallbackToken("pi_123", SECRET);
		expect(verifyCallbackToken(token, SECRET)).toBe("pi_123");
	});

	it("is url/path-safe and free of Daraja-banned substrings", () => {
		const token = signCallbackToken("pi_abc", SECRET);
		expect(token).toMatch(/^[A-Za-z0-9_.]+$/);
		for (const banned of ["mpesa", "safaricom", "sql", "exe", "cmd", "query"]) {
			expect(token.toLowerCase()).not.toContain(banned);
		}
	});

	it("rejects a forged signature", () => {
		const token = signCallbackToken("pi_123", SECRET);
		const forged = `${token.split(".")[0]}.${"0".repeat(64)}`;
		expect(verifyCallbackToken(forged, SECRET)).toBeNull();
	});

	it("rejects a token signed with a different secret", () => {
		const token = signCallbackToken("pi_123", "other-secret");
		expect(verifyCallbackToken(token, SECRET)).toBeNull();
	});

	it("rejects malformed / missing tokens", () => {
		expect(verifyCallbackToken(undefined, SECRET)).toBeNull();
		expect(verifyCallbackToken("", SECRET)).toBeNull();
		expect(verifyCallbackToken("no-separator", SECRET)).toBeNull();
		expect(verifyCallbackToken(".onlysig", SECRET)).toBeNull();
	});

	it("returns null when no secret is configured (never silently accept)", () => {
		const token = signCallbackToken("pi_123", SECRET);
		expect(verifyCallbackToken(token, "")).toBeNull();
	});
});

describe("isStkCallbackBody", () => {
	it("recognizes an STK callback and rejects other shapes", () => {
		expect(isStkCallbackBody(stkBody())).toBe(true);
		expect(isStkCallbackBody({ TransID: "C2B_1", TransAmount: "5" })).toBe(
			false,
		);
		expect(isStkCallbackBody({ Result: { ResultCode: 0 } })).toBe(false);
		expect(isStkCallbackBody(null)).toBe(false);
		expect(isStkCallbackBody("nope")).toBe(false);
	});
});

describe("extractStkCheckoutRequestId", () => {
	it("reads the CheckoutRequestID an STK body names", () => {
		expect(extractStkCheckoutRequestId(stkBody())).toBe("ws_CO_1");
	});

	it("returns null when absent or not STK-shaped", () => {
		expect(
			extractStkCheckoutRequestId({ Body: { stkCallback: {} } }),
		).toBeNull();
		expect(
			extractStkCheckoutRequestId({ Result: { ResultCode: 0 } }),
		).toBeNull();
		expect(extractStkCheckoutRequestId(null)).toBeNull();
	});
});

describe("checkStkCallbackToken (STK-scoped, opt-in, per-intent bound)", () => {
	const validToken = signCallbackToken("pi_123", SECRET);

	it("is inactive when no secret is configured (opt-in)", () => {
		expect(
			checkStkCallbackToken(stkBody(), undefined, "", "pi_123"),
		).toBeNull();
	});

	it("passes an STK callback whose valid token attests to the named intent", () => {
		expect(
			checkStkCallbackToken(stkBody(), validToken, SECRET, "pi_123"),
		).toBeNull();
	});

	it("rejects STK callbacks with a missing or invalid token", () => {
		expect(checkStkCallbackToken(stkBody(), undefined, SECRET, "pi_123")).toBe(
			"missing_or_invalid_token",
		);
		expect(
			checkStkCallbackToken(stkBody(), "pi_123.deadbeef", SECRET, "pi_123"),
		).toBe("missing_or_invalid_token");
	});

	it("rejects a valid token minted for a DIFFERENT intent (cross-intent replay)", () => {
		// Token is signed for pi_123 but the body resolves to pi_999 — the exact
		// replay this binding closes.
		expect(checkStkCallbackToken(stkBody(), validToken, SECRET, "pi_999")).toBe(
			"intent_mismatch",
		);
	});

	it("rejects when the body's intent cannot be resolved (no binding possible)", () => {
		expect(checkStkCallbackToken(stkBody(), validToken, SECRET, null)).toBe(
			"intent_mismatch",
		);
	});

	it("does NOT scope non-STK results (reversal/status/c2b pass untouched)", () => {
		// These share the route but never carry a token — must not be rejected.
		expect(
			checkStkCallbackToken(
				{ Result: { ResultCode: 0 } },
				undefined,
				SECRET,
				null,
			),
		).toBeNull();
		expect(
			checkStkCallbackToken(
				{ TransID: "C2B_1", TransAmount: "5" },
				undefined,
				SECRET,
				null,
			),
		).toBeNull();
	});
});
