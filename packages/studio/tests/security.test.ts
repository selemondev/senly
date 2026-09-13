import { describe, expect, it } from "vitest";

import {
	createStudioGuard,
	generatePairingToken,
	studioOriginAllowlist,
} from "../src/server/security";

const stubRequest = (headers: Record<string, string | null>) => ({
	headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
	url: "http://127.0.0.1:4983/api/studio/handshake",
});

describe("pairing token", () => {
	it("is 43-char base64url and unique per call", () => {
		const a = generatePairingToken();
		const b = generatePairingToken();
		expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(a).not.toBe(b);
	});
});

describe("studio guard", () => {
	const token = generatePairingToken();
	const guard = createStudioGuard(token, studioOriginAllowlist(4983));

	it("accepts a valid token with no origin (curl, localhost fetch)", () => {
		const result = guard.authorize(stubRequest({ "x-studio-token": token }));
		expect(result.ok).toBe(true);
	});

	it("accepts the hosted studio origin with a valid token", () => {
		const result = guard.authorize(
			stubRequest({
				"x-studio-token": token,
				origin: "https://studio.senly.app",
			}),
		);
		expect(result.ok).toBe(true);
	});

	it("rejects a wrong or missing token with 401", () => {
		expect(
			guard.authorize(stubRequest({ "x-studio-token": "nope" })),
		).toMatchObject({ ok: false, status: 401 });
		expect(guard.authorize(stubRequest({}))).toMatchObject({
			ok: false,
			status: 401,
		});
	});

	// The compare is constant-time, so it runs over byte arrays rather than
	// strings: a same-length near-miss and a length mismatch must both be
	// refused, and the length branch must not throw.
	it("rejects a wrong token of the same length", () => {
		const wrong = generatePairingToken();
		expect(wrong).toHaveLength(token.length);
		expect(
			guard.authorize(stubRequest({ "x-studio-token": wrong })),
		).toMatchObject({ ok: false, status: 401 });
	});

	it("rejects tokens that differ only in length", () => {
		expect(
			guard.authorize(stubRequest({ "x-studio-token": `${token}x` })),
		).toMatchObject({ ok: false, status: 401 });
		expect(
			guard.authorize(stubRequest({ "x-studio-token": token.slice(0, -1) })),
		).toMatchObject({ ok: false, status: 401 });
		expect(
			guard.authorize(stubRequest({ "x-studio-token": "" })),
		).toMatchObject({ ok: false, status: 401 });
	});

	it("rejects a foreign origin with 403 even with a valid token", () => {
		const result = guard.authorize(
			stubRequest({
				"x-studio-token": token,
				origin: "https://evil.example",
			}),
		);
		expect(result).toMatchObject({ ok: false, status: 403 });
	});
});
