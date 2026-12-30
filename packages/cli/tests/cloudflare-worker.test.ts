import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { expect, it, vi } from "vitest";

import gateway from "../src/cloudflare/gateway";

const hostname = "studio.acme.test";
const url = "https://" + hostname;
const owner = "owner@acme.test";
const issuer = "https://account.cloudflareaccess.com";
const env = {
	STUDIO_HOST: hostname,
	STUDIO_MODE: "production" as const,
	ACCESS_AUD: "studio",
	STUDIO_OWNER: owner,
	ACCESS_ISSUER: issuer,
	ASSETS: { fetch: async () => new Response("index") },
};

it("publishes only static assets during development, on the configured hostname", async () => {
	const development = { ...env, STUDIO_MODE: "development" as const };
	expect(
		await (await gateway.fetch(new Request(url), development)).text(),
	).toBe("index");
	for (const target of [
		url + "/api/studio/handshake",
		url + "/__senly/relay",
		"https://preview.workers.dev/",
	]) {
		expect((await gateway.fetch(new Request(target), development)).status).toBe(
			404,
		);
	}
});

it("shares the development origin with registered callbacks and keeps the production relay separate", async () => {
	const path = "/billing/scopes/test/cards";
	const calls: string[] = [];
	const development = {
		...env,
		STUDIO_MODE: "development" as const,
		EXPOSE: "callbacks" as const,
		CALLBACKS: JSON.stringify([
			{ path, kind: "event" },
			{ path: "/billing/return", kind: "return" },
		]),
		RELAY: {
			getByName: (name: string) => ({
				fetch: async (request: Request) => {
					calls.push(name);
					expect(request.headers.has("cookie")).toBe(false);
					return new Response((await request.text()) || "received", {
						headers: { "set-cookie": "bad=1", "content-type": "text/html" },
					});
				},
			}),
		},
	};
	const call = (
		route: string,
		method = "GET",
		headers: Record<string, string> = {},
	) =>
		gateway.fetch(
			new Request(url + route, {
				method,
				headers,
				body: method === "POST" ? "original" : null,
			}),
			development,
		);
	expect(await (await call("/")).text()).toBe("index");
	expect((await call(path)).status).toBe(404);
	expect((await call("/api/studio/handshake")).status).toBe(404);
	expect((await call("/api/billing/private", "POST")).status).toBe(404);
	expect((await call("/__senly/relay")).status).toBe(404);
	const response = await call(path + "?q=1", "POST", { cookie: "secret=1" });
	expect(await response.text()).toBe("original");
	expect(response.headers.get("set-cookie")).toBeNull();
	expect(response.headers.get("content-security-policy")).toContain("sandbox");
	expect(await (await call("/billing/return")).text()).toBe("received");
	expect(
		(
			await call("/__senly/relay", "GET", {
				upgrade: "websocket",
				"x-senly-relay-auth": "signed",
			})
		).status,
	).toBe(200);
	expect(calls).toEqual(Array(3).fill("callbacks:" + hostname));
	expect(
		(
			await gateway.fetch(new Request(url + path, { method: "POST" }), {
				...development,
				STUDIO_MODE: "production",
			})
		).status,
	).toBe(403);
	expect(calls).toHaveLength(3);
});

it("requires the signed owner identity for production assets and each API request, even with the public marker", async () => {
	const { publicKey, privateKey } = await generateKeyPair("RS256");
	const jwk = await exportJWK(publicKey);
	const sign = async (email: string, aud = "studio", exp = "1h") =>
		new SignJWT({ email })
			.setProtectedHeader({ alg: "RS256", kid: "test" })
			.setAudience(aud)
			.setIssuer(issuer)
			.setSubject("user")
			.setExpirationTime(exp)
			.sign(privateKey);
	const seen: Request[] = [];
	const production = {
		...env,
		RELAY: {
			getByName: () => ({
				fetch: async (request: Request) => {
					seen.push(request);
					return new Response("data", {
						headers: { "set-cookie": "private=1" },
					});
				},
			}),
		},
	};
	const request = (jwt: string, path = "/", init: RequestInit = {}) =>
		gateway.fetch(
			new Request(url + path, {
				...init,
				headers: {
					"cf-access-jwt-assertion": jwt,
					"x-studio-token": "cloudflare-access",
					...init.headers,
				},
			}),
			production,
		);
	const api = "/api/studio/domain/refunds";
	const signed = await sign(owner);
	const denied = [
		"",
		"invalid",
		await sign("other@acme.test"),
		await sign(owner, "other"),
		await sign(owner, "studio", "-1h"),
	];
	const mock = vi
		.spyOn(globalThis, "fetch")
		.mockImplementation(async (input) => {
			if (String(input) !== issuer + "/cdn-cgi/access/certs")
				throw new Error("Unexpected remote request.");
			return Response.json({ keys: [{ ...jwk, kid: "test" }] });
		});
	try {
		for (const assertion of denied) {
			expect((await request(assertion)).status).toBe(403);
			expect((await request(assertion, api)).status).toBe(403);
		}
		expect((await request(signed)).status).toBe(200);
		expect(
			(
				await request(signed, api, {
					headers: { "x-studio-token": "dev-token" },
				})
			).status,
		).toBe(403);
		for (const origin of ["https://other.test", "null", ""]) {
			expect(
				(await request(signed, api, { method: "POST", headers: { origin } }))
					.status,
			).toBe(403);
		}
		const response = await request(signed, api, {
			method: "POST",
			headers: {
				origin: url,
				cookie: "session=test",
				"idempotency-key": "123",
				"cf-access-authenticated-user-email": owner,
			},
			body: "payload",
		});
		expect(await response.text()).toBe("data");
		expect(response.headers.get("set-cookie")).toBeNull();
		expect(response.headers.get("cache-control")).toBe("private, no-store");
		expect(seen).toHaveLength(1);
		expect(await seen[0]?.text()).toBe("payload");
		expect(seen[0]?.headers.get("idempotency-key")).toBe("123");
		for (const name of [
			"cookie",
			"cf-access-jwt-assertion",
			"cf-access-authenticated-user-email",
			"origin",
			"x-studio-token",
		])
			expect(seen[0]?.headers.has(name)).toBe(false);
	} finally {
		mock.mockRestore();
	}
});
