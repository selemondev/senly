import { describe, expect, it } from "vitest";

import {
	clearOAuthNonceCookie,
	signOAuthState,
	startOAuthFlow,
	verifyOAuthState,
} from "@/core/benefits/oauth-state";

const SECRET = "instance-secret-abcdefghijklmnopqrstuvwxyz";
const PORTAL_TOKEN =
	"01923f3a-7c2e-7000-8000-000000000001.deadbeefcafef00ddeadbeefcafef00d";
const NOW = 1_800_000_000;
const NONCE = "browser-nonce-0123456789";
const REDIRECT_URI = "https://pay.example.com/api/discord/oauth/callback";
const COOKIE = `senly_oauth_discord=${NONCE}`;

const sign = (
	overrides: Partial<Parameters<typeof signOAuthState>[0]> = {},
): string =>
	signOAuthState(
		{
			portalToken: PORTAL_TOKEN,
			provider: "DISCORD",
			nonce: NONCE,
			nowSeconds: NOW,
			...overrides,
		},
		SECRET,
	);

describe("oauth-state", () => {
	it("round-trips: a signed state verifies to its payload with the matching cookie", () => {
		const payload = verifyOAuthState(sign(), SECRET, NOW, COOKIE);
		expect(payload).not.toBeNull();
		expect(payload?.portalToken).toBe(PORTAL_TOKEN);
		expect(payload?.provider).toBe("DISCORD");
		expect(payload?.expiresAt).toBe(NOW + 600);
	});

	it("never carries the raw nonce in the state", () => {
		const state = sign();
		const decoded = Buffer.from(
			state.split(".")[0] ?? "",
			"base64url",
		).toString("utf8");
		expect(decoded).not.toContain(NONCE);
	});

	it("rejects a valid state when the browser has no nonce cookie", () => {
		expect(verifyOAuthState(sign(), SECRET, NOW, undefined)).toBeNull();
		expect(verifyOAuthState(sign(), SECRET, NOW, "")).toBeNull();
		expect(verifyOAuthState(sign(), SECRET, NOW, "other=1")).toBeNull();
	});

	it("rejects a valid state when the nonce cookie belongs to another flow", () => {
		expect(
			verifyOAuthState(
				sign(),
				SECRET,
				NOW,
				"senly_oauth_discord=someone-elses-nonce",
			),
		).toBeNull();
	});

	it("rejects a state whose provider cookie is missing even when another provider's cookie matches", () => {
		expect(
			verifyOAuthState(sign(), SECRET, NOW, `senly_oauth_github=${NONCE}`),
		).toBeNull();
	});

	it("finds the nonce among other cookies", () => {
		expect(
			verifyOAuthState(sign(), SECRET, NOW, `a=1; ${COOKIE}; b=2`),
		).not.toBeNull();
	});

	it("rejects a state signed with a different secret (CSRF defense)", () => {
		expect(verifyOAuthState(sign(), "other-secret", NOW, COOKIE)).toBeNull();
	});

	it("rejects an expired state", () => {
		const state = sign({ ttlSeconds: 60 });
		expect(verifyOAuthState(state, SECRET, NOW + 61, COOKIE)).toBeNull();
		expect(verifyOAuthState(state, SECRET, NOW + 59, COOKIE)).not.toBeNull();
	});

	it("rejects a tampered payload (signature no longer matches)", () => {
		const [encoded, sig] = sign().split(".");
		const tampered = `${encoded!.slice(0, -1)}${encoded!.at(-1) === "A" ? "B" : "A"}.${sig}`;
		expect(verifyOAuthState(tampered, SECRET, NOW, COOKIE)).toBeNull();
	});

	it("preserves the provider (domain separation)", () => {
		const gh = sign({ provider: "GITHUB_REPOSITORY" });
		expect(
			verifyOAuthState(
				gh,
				SECRET,
				NOW,
				`senly_oauth_github_repository=${NONCE}`,
			)?.provider,
		).toBe("GITHUB_REPOSITORY");
	});

	it("rejects malformed / empty states", () => {
		expect(verifyOAuthState("", SECRET, NOW, COOKIE)).toBeNull();
		expect(verifyOAuthState("no-separator", SECRET, NOW, COOKIE)).toBeNull();
		expect(verifyOAuthState(".sig", SECRET, NOW, COOKIE)).toBeNull();
		expect(verifyOAuthState(null, SECRET, NOW, COOKIE)).toBeNull();
	});

	it("requires portalToken, nonce and secret to sign", () => {
		expect(() => sign({ portalToken: "" })).toThrow();
		expect(() => sign({ nonce: "" })).toThrow();
		expect(() =>
			signOAuthState(
				{
					portalToken: PORTAL_TOKEN,
					provider: "DISCORD",
					nonce: NONCE,
					nowSeconds: NOW,
				},
				"",
			),
		).toThrow();
	});
});

describe("startOAuthFlow", () => {
	const start = (redirectUri = REDIRECT_URI) =>
		startOAuthFlow(
			{
				portalToken: PORTAL_TOKEN,
				provider: "DISCORD",
				nowSeconds: NOW,
				redirectUri,
			},
			SECRET,
		);

	it("issues a state that verifies only with its own cookie", () => {
		const first = start();
		const second = start();
		const firstCookie = first.nonceCookie.split(";")[0] ?? "";
		const secondCookie = second.nonceCookie.split(";")[0] ?? "";
		expect(firstCookie).not.toBe(secondCookie);
		expect(
			verifyOAuthState(first.state, SECRET, NOW, firstCookie),
		).not.toBeNull();
		expect(verifyOAuthState(first.state, SECRET, NOW, secondCookie)).toBeNull();
	});

	it("sets an HttpOnly, Secure, SameSite=Lax cookie scoped to the callback path", () => {
		const attributes = start().nonceCookie.split("; ").slice(1);
		expect(attributes).toEqual([
			"Max-Age=600",
			"Path=/api/discord/oauth/callback",
			"HttpOnly",
			"Secure",
			"SameSite=Lax",
		]);
	});

	it("sets Secure only when the callback URL is https", () => {
		const secureFlag = (uri: string) =>
			start(uri).nonceCookie.split("; ").includes("Secure");
		expect(secureFlag("https://pay.example.com/discord/oauth/callback")).toBe(
			true,
		);
		expect(secureFlag("https://localhost:3000/discord/oauth/callback")).toBe(
			true,
		);
		expect(secureFlag("http://localhost:3000/discord/oauth/callback")).toBe(
			false,
		);
		expect(secureFlag("http://192.168.1.20:3000/discord/oauth/callback")).toBe(
			false,
		);
		expect(secureFlag("http://host.local/discord/oauth/callback")).toBe(false);
	});

	it("clears the cookie with Max-Age=0 on the same path", () => {
		const cleared = clearOAuthNonceCookie("DISCORD", REDIRECT_URI);
		expect(cleared.split("; ")).toEqual([
			"senly_oauth_discord=",
			"Max-Age=0",
			"Path=/api/discord/oauth/callback",
			"HttpOnly",
			"Secure",
			"SameSite=Lax",
		]);
	});
});
