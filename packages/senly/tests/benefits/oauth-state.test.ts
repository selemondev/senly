import { describe, expect, it } from "vitest";

import { signOAuthState, verifyOAuthState } from "@/core/benefits/oauth-state";

const SECRET = "instance-secret-abcdefghijklmnopqrstuvwxyz";
// A realistic portal token: `<uuid>.<hmacHex>` — contains a dot, no colons.
const PORTAL_TOKEN =
	"01923f3a-7c2e-7000-8000-000000000001.deadbeefcafef00ddeadbeefcafef00d";
const NOW = 1_800_000_000;

describe("oauth-state", () => {
	it("round-trips: a signed state verifies to its payload", () => {
		const state = signOAuthState(
			{ portalToken: PORTAL_TOKEN, provider: "DISCORD", nowSeconds: NOW },
			SECRET,
		);
		const payload = verifyOAuthState(state, SECRET, NOW);
		expect(payload).not.toBeNull();
		expect(payload?.portalToken).toBe(PORTAL_TOKEN);
		expect(payload?.provider).toBe("DISCORD");
		expect(payload?.expiresAt).toBe(NOW + 600);
	});

	it("rejects a state signed with a different secret (CSRF defense)", () => {
		const state = signOAuthState(
			{ portalToken: PORTAL_TOKEN, provider: "DISCORD", nowSeconds: NOW },
			SECRET,
		);
		expect(verifyOAuthState(state, "other-secret", NOW)).toBeNull();
	});

	it("rejects an expired state", () => {
		const state = signOAuthState(
			{
				portalToken: PORTAL_TOKEN,
				provider: "DISCORD",
				nowSeconds: NOW,
				ttlSeconds: 60,
			},
			SECRET,
		);
		expect(verifyOAuthState(state, SECRET, NOW + 61)).toBeNull();
		// Still valid one second before expiry.
		expect(verifyOAuthState(state, SECRET, NOW + 59)).not.toBeNull();
	});

	it("rejects a tampered payload (signature no longer matches)", () => {
		const state = signOAuthState(
			{ portalToken: PORTAL_TOKEN, provider: "DISCORD", nowSeconds: NOW },
			SECRET,
		);
		const [encoded, sig] = state.split(".");
		// Flip a char in the encoded payload.
		const tampered = `${encoded!.slice(0, -1)}${encoded!.at(-1) === "A" ? "B" : "A"}.${sig}`;
		expect(verifyOAuthState(tampered, SECRET, NOW)).toBeNull();
	});

	it("preserves the provider (domain separation)", () => {
		const gh = signOAuthState(
			{
				portalToken: PORTAL_TOKEN,
				provider: "GITHUB_REPOSITORY",
				nowSeconds: NOW,
			},
			SECRET,
		);
		expect(verifyOAuthState(gh, SECRET, NOW)?.provider).toBe(
			"GITHUB_REPOSITORY",
		);
	});

	it("rejects malformed / empty states", () => {
		expect(verifyOAuthState("", SECRET, NOW)).toBeNull();
		expect(verifyOAuthState("no-separator", SECRET, NOW)).toBeNull();
		expect(verifyOAuthState(".sig", SECRET, NOW)).toBeNull();
		expect(verifyOAuthState(null, SECRET, NOW)).toBeNull();
	});

	it("requires portalToken and secret to sign", () => {
		expect(() =>
			signOAuthState(
				{ portalToken: "", provider: "DISCORD", nowSeconds: NOW },
				SECRET,
			),
		).toThrow();
		expect(() =>
			signOAuthState(
				{ portalToken: PORTAL_TOKEN, provider: "DISCORD", nowSeconds: NOW },
				"",
			),
		).toThrow();
	});
});
