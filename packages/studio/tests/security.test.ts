import { describe, expect, it } from "vitest";

import {
	createStudioGuard,
	generatePairingToken,
	isLoopbackHost,
	studioOriginAllowlist,
	studioUrl,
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
	const guard = createStudioGuard(
		token,
		studioOriginAllowlist(4983, undefined, "https://studio.acme.test"),
	);

	it("accepts a valid token with no origin (curl, localhost fetch)", () => {
		const result = guard.authorize(stubRequest({ "x-studio-token": token }));
		expect(result.ok).toBe(true);
	});

	it("accepts the hosted studio origin with a valid token", () => {
		const result = guard.authorize(
			stubRequest({
				"x-studio-token": token,
				origin: "https://studio.acme.test",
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

describe("studio host", () => {
	it("classifies loopback hosts", () => {
		expect(isLoopbackHost("127.0.0.1")).toBe(true);
		expect(isLoopbackHost("localhost")).toBe(true);
		expect(isLoopbackHost("::1")).toBe(true);
		expect(isLoopbackHost("0.0.0.0")).toBe(false);
		expect(isLoopbackHost("192.168.1.20")).toBe(false);
	});

	it("builds a browsable url for wildcard, named and IPv6 hosts", () => {
		expect(studioUrl("0.0.0.0", 4983)).toBe("http://127.0.0.1:4983");
		expect(studioUrl("::", 4983)).toBe("http://[::1]:4983");
		expect(studioUrl("192.168.1.20", 4983)).toBe("http://192.168.1.20:4983");
		expect(studioUrl("fd00::2", 4983)).toBe("http://[fd00::2]:4983");
	});

	it("adds the bound host origin to the allowlist", () => {
		expect(studioOriginAllowlist(4983)).toEqual([
			"http://127.0.0.1:4983",
			"http://localhost:4983",
		]);
		expect(studioOriginAllowlist(4983, "192.168.1.20")).toContain(
			"http://192.168.1.20:4983",
		);
	});

	it("accepts the request host as origin only for wildcard binds", () => {
		const token = generatePairingToken();
		const request = stubRequest({
			"x-studio-token": token,
			origin: "http://192.168.1.20:4983",
			host: "192.168.1.20:4983",
		});
		const strict = createStudioGuard(token, studioOriginAllowlist(4983));
		const wildcard = createStudioGuard(token, studioOriginAllowlist(4983), {
			acceptRequestHost: true,
		});
		expect(strict.authorize(request)).toMatchObject({ ok: false, status: 403 });
		expect(wildcard.authorize(request).ok).toBe(true);
	});
});
