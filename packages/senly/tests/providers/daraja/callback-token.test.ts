import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
	CALLBACK_TOKEN_TTL_SECONDS,
	checkStkCallbackToken,
	extractStkCheckoutRequestId,
	isStkCallbackBody,
	signCallbackToken,
	verifyCallbackToken,
} from "@/core/providers/daraja/callback-token";

const SECRET = "test-callback-secret";
const NOW = new Date("2026-11-13T09:00:00.000Z");
const after = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);

const stkBody = () => ({
	Body: { stkCallback: { CheckoutRequestID: "ws_CO_1", ResultCode: 0 } },
});

describe("callback token (per-transaction defense-in-depth)", () => {
	it("round-trips: a signed token verifies to its intent id", () => {
		const token = signCallbackToken("pi_123", SECRET, NOW);
		expect(verifyCallbackToken(token, SECRET, NOW)).toBe("pi_123");
	});

	it("is url/path-safe and free of Daraja-banned substrings", () => {
		const token = signCallbackToken("pi_abc", SECRET, NOW);
		expect(token).toMatch(/^[A-Za-z0-9_.]+$/);
		for (const banned of ["mpesa", "safaricom", "sql", "exe", "cmd", "query"]) {
			expect(token.toLowerCase()).not.toContain(banned);
		}
	});

	it("rejects a forged signature", () => {
		const token = signCallbackToken("pi_123", SECRET, NOW);
		const forged = `${token.split(".").slice(0, 2).join(".")}.${"0".repeat(64)}`;
		expect(verifyCallbackToken(forged, SECRET, NOW)).toBeNull();
	});

	it("rejects a multi-byte signature of the right length without throwing", () => {
		const [intentId, expiresAt] = signCallbackToken(
			"pi_123",
			SECRET,
			NOW,
		).split(".");
		const multiByte = `${intentId}.${expiresAt}.${"é".repeat(64)}`;

		expect(verifyCallbackToken(multiByte, SECRET, NOW)).toBeNull();
	});

	it("rejects a token signed with a different secret", () => {
		const token = signCallbackToken("pi_123", "other-secret", NOW);
		expect(verifyCallbackToken(token, SECRET, NOW)).toBeNull();
	});

	it("rejects malformed / missing tokens", () => {
		expect(verifyCallbackToken(undefined, SECRET, NOW)).toBeNull();
		expect(verifyCallbackToken("", SECRET, NOW)).toBeNull();
		expect(verifyCallbackToken("no-separator", SECRET, NOW)).toBeNull();
		expect(verifyCallbackToken(".onlysig", SECRET, NOW)).toBeNull();
	});

	it("returns null when no secret is configured (never silently accept)", () => {
		const token = signCallbackToken("pi_123", SECRET, NOW);
		expect(verifyCallbackToken(token, "", NOW)).toBeNull();
	});
});

describe("callback token expiry", () => {
	it("verifies until the token's lifetime ends and not after", () => {
		const token = signCallbackToken("pi_123", SECRET, NOW);

		expect(
			verifyCallbackToken(token, SECRET, after(CALLBACK_TOKEN_TTL_SECONDS - 1)),
		).toBe("pi_123");
		expect(
			verifyCallbackToken(token, SECRET, after(CALLBACK_TOKEN_TTL_SECONDS)),
		).toBeNull();
		expect(
			verifyCallbackToken(token, SECRET, after(CALLBACK_TOKEN_TTL_SECONDS * 7)),
		).toBeNull();
	});

	it("lives for 24 hours", () => {
		expect(CALLBACK_TOKEN_TTL_SECONDS).toBe(24 * 60 * 60);
	});

	it("rejects a token whose expiry was moved later", () => {
		const [intentId, , signature] = signCallbackToken(
			"pi_123",
			SECRET,
			NOW,
		).split(".");
		const extended = `${intentId}.${Math.floor(NOW.getTime() / 1000) + 10 * CALLBACK_TOKEN_TTL_SECONDS}.${signature}`;

		expect(
			verifyCallbackToken(extended, SECRET, after(CALLBACK_TOKEN_TTL_SECONDS)),
		).toBeNull();
	});

	it("rejects a token with no expiry, as issued before tokens expired", () => {
		const legacy = `pi_123.${createHmac("sha256", SECRET).update("pi_123").digest("hex")}`;

		expect(verifyCallbackToken(legacy, SECRET, NOW)).toBeNull();
	});

	it("rejects an expired token at the STK check", () => {
		const token = signCallbackToken("pi_123", SECRET, NOW);

		expect(
			checkStkCallbackToken(
				stkBody(),
				token,
				SECRET,
				"pi_123",
				after(CALLBACK_TOKEN_TTL_SECONDS),
			),
		).toBe("missing_or_invalid_token");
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
	const validToken = signCallbackToken("pi_123", SECRET, NOW);

	it("is inactive when no secret is configured (opt-in)", () => {
		expect(
			checkStkCallbackToken(stkBody(), undefined, "", "pi_123", NOW),
		).toBeNull();
	});

	it("passes an STK callback whose valid token attests to the named intent", () => {
		expect(
			checkStkCallbackToken(stkBody(), validToken, SECRET, "pi_123", NOW),
		).toBeNull();
	});

	it("rejects STK callbacks with a missing or invalid token", () => {
		expect(
			checkStkCallbackToken(stkBody(), undefined, SECRET, "pi_123", NOW),
		).toBe("missing_or_invalid_token");
		expect(
			checkStkCallbackToken(
				stkBody(),
				"pi_123.deadbeef",
				SECRET,
				"pi_123",
				NOW,
			),
		).toBe("missing_or_invalid_token");
	});

	it("rejects a valid token minted for a DIFFERENT intent (cross-intent replay)", () => {
		expect(
			checkStkCallbackToken(stkBody(), validToken, SECRET, "pi_999", NOW),
		).toBe("intent_mismatch");
	});

	it("rejects when the body's intent cannot be resolved (no binding possible)", () => {
		expect(
			checkStkCallbackToken(stkBody(), validToken, SECRET, null, NOW),
		).toBe("intent_mismatch");
	});

	it("does NOT scope non-STK results (reversal/status/c2b pass untouched)", () => {
		expect(
			checkStkCallbackToken(
				{ Result: { ResultCode: 0 } },
				undefined,
				SECRET,
				null,
				NOW,
			),
		).toBeNull();
		expect(
			checkStkCallbackToken(
				{ TransID: "C2B_1", TransAmount: "5" },
				undefined,
				SECRET,
				null,
				NOW,
			),
		).toBeNull();
	});
});
