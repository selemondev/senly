import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import * as z from "zod";

import type { DomainRoute } from "../src/lanes/domain";
import { DOMAIN_LANE_BASE } from "../src/lanes/domain";
import { buildHandshake, startStudioConnector } from "../src/server/connector";
import { generatePairingToken } from "../src/server/security";
import { bootOnFreePort } from "./support/free-port";

const handshakeResponseSchema = z.object({
	protocolVersion: z.string(),
	apiVersion: z.string(),
	testClocks: z.boolean(),
});

const errorResponseSchema = z.object({
	code: z.string(),
	message: z.string(),
});

type StreamingRequestInit = RequestInit & { duplex: "half" };

const servers: Array<() => Promise<void>> = [];

afterEach(async () => {
	await Promise.all(servers.splice(0).map((stop) => stop()));
});

const bootConnector = async (
	readOnly = false,
	appName = "connector-test",
	domain?: DomainRoute[],
): Promise<{ url: string; token: string }> => {
	const token = generatePairingToken();
	const handshake = buildHandshake({
		connectorVersion: "0.0.0",
		apiVersion: "2026-11-26",
		appName,
		nodeEnv: "development",
		readOnly,
		testClocks: false,
		billingTimeZone: "Africa/Nairobi",
	});
	const server = await bootOnFreePort((port) =>
		startStudioConnector({
			hostedOrigin: "https://studio.acme.test",
			port,
			token,
			handshake,
			domain,
			shellRoot: join(tmpdir(), "senly-studio-absent-ui-bundle"),
		}),
	);
	servers.push(server.stop);
	return { url: server.url, token };
};

describe("studio connector", () => {
	it("listens on the requested host", async () => {
		const token = generatePairingToken();
		const server = await startStudioConnector({
			port: 0,
			host: "0.0.0.0",
			token,
			handshake: buildHandshake({
				connectorVersion: "0.0.0",
				apiVersion: "2026-11-26",
				appName: "connector-host-test",
				nodeEnv: "development",
				readOnly: false,
				testClocks: false,
				billingTimeZone: "Africa/Nairobi",
			}),
			shellRoot: join(tmpdir(), "senly-studio-absent-ui-bundle"),
		});
		servers.push(server.stop);
		const response = await fetch(`${server.url}/api/studio/handshake`, {
			headers: { "x-studio-token": token },
		});
		expect(response.status).toBe(200);
	});

	it("serves the shell page with an environment banner", async () => {
		const { url } = await bootConnector();
		const page = await (await fetch(url)).text();
		expect(page).toContain("Senly Studio");
		expect(page).toContain("development");
	});

	it("escapes markup-bearing app names in the shell page", async () => {
		const { url } = await bootConnector(false, `"<script>alert(1)</script>"`);
		const page = await (await fetch(url)).text();
		expect(page).not.toContain("<script>");
		expect(page).toContain("&quot;&lt;script&gt;alert(1)&lt;/script&gt;&quot;");
	});

	it("guards the handshake endpoint with the pairing token", async () => {
		const { url, token } = await bootConnector();
		const denied = await fetch(`${url}/api/studio/handshake`);
		expect(denied.status).toBe(401);

		const granted = await fetch(`${url}/api/studio/handshake`, {
			headers: { "x-studio-token": token },
		});
		expect(granted.status).toBe(200);
		const info = handshakeResponseSchema.parse(await granted.json());
		expect(info.protocolVersion).toBe("1.0");
		expect(info.apiVersion).toBe("2026-11-26");
		expect(info.testClocks).toBe(false);
	});

	it("answers hosted-origin preflights with private-network access", async () => {
		const { url } = await bootConnector();
		const preflight = await fetch(`${url}/api/studio/handshake`, {
			method: "OPTIONS",
			headers: {
				origin: "https://studio.acme.test",
				"access-control-request-method": "GET",
				"access-control-request-headers": "x-studio-token",
			},
		});
		expect(preflight.status).toBe(204);
		expect(preflight.headers.get("access-control-allow-origin")).toBe(
			"https://studio.acme.test",
		);
		expect(preflight.headers.get("access-control-allow-private-network")).toBe(
			"true",
		);
	});

	it("rejects foreign-origin requests with a valid token", async () => {
		const { url, token } = await bootConnector();
		const blocked = await fetch(`${url}/api/studio/handshake`, {
			headers: {
				"x-studio-token": token,
				origin: "https://evil.example",
			},
		});
		expect(blocked.status).toBe(403);
	});
});

describe("studio connector domain dispatch", () => {
	const stubRoutes = () => {
		const seen: Array<{ op: string; body: unknown }> = [];
		const routes: DomainRoute[] = [
			{
				method: "GET",
				op: "customers.list",
				path: `${DOMAIN_LANE_BASE}/customers`,
				handle: async () => {
					seen.push({ op: "customers.list", body: undefined });
					return { status: 200, body: { data: [], hasMore: false } };
				},
			},
			{
				method: "POST",
				op: "customers.create",
				path: `${DOMAIN_LANE_BASE}/customers`,
				handle: async (_url, body) => {
					seen.push({ op: "customers.create", body });
					return { status: 201, body: { id: "cus_1" } };
				},
			},
			{
				method: "PUT",
				op: "customers.update",
				path: `${DOMAIN_LANE_BASE}/customers/:id`,
				handle: async (_url, body) => {
					seen.push({ op: "customers.update", body });
					return { status: 200, body: { id: "cus_1", updated: true } };
				},
			},
			{
				method: "DELETE",
				op: "customers.delete",
				path: `${DOMAIN_LANE_BASE}/customers/:id`,
				handle: async (_url, body) => {
					seen.push({ op: "customers.delete", body });
					return { status: 200, body: { id: "cus_1", deleted: true } };
				},
			},
		];
		return { routes, seen };
	};

	const post = (url: string, token: string, body: string): Promise<Response> =>
		fetch(`${url}${DOMAIN_LANE_BASE}/customers`, {
			method: "POST",
			headers: { "x-studio-token": token, "content-type": "application/json" },
			body,
		});

	it("hands the parsed body to the matched route", async () => {
		const { routes, seen } = stubRoutes();
		const { url, token } = await bootConnector(false, "dispatch", routes);

		const response = await post(
			url,
			token,
			JSON.stringify({ email: "ada@example.com", first_name: "Ada" }),
		);

		expect(response.status).toBe(201);
		expect(await response.json()).toEqual({ id: "cus_1" });
		expect(seen).toEqual([
			{
				op: "customers.create",
				body: { email: "ada@example.com", first_name: "Ada" },
			},
		]);
	});

	it("reads a body for a put and dispatches a delete without one", async () => {
		const { routes, seen } = stubRoutes();
		const { url, token } = await bootConnector(false, "put-delete", routes);
		const detail = `${url}${DOMAIN_LANE_BASE}/customers/cus_1`;

		const updated = await fetch(detail, {
			method: "PUT",
			headers: { "x-studio-token": token, "content-type": "application/json" },
			body: JSON.stringify({ last_name: "Lovelace" }),
		});
		expect(updated.status).toBe(200);
		expect(await updated.json()).toEqual({ id: "cus_1", updated: true });

		const deleted = await fetch(detail, {
			method: "DELETE",
			headers: { "x-studio-token": token },
		});
		expect(deleted.status).toBe(200);
		expect(await deleted.json()).toEqual({ id: "cus_1", deleted: true });

		expect(seen).toEqual([
			{ op: "customers.update", body: { last_name: "Lovelace" } },
			{ op: "customers.delete", body: undefined },
		]);
	});

	it("refuses a mutation on a read-only connector before reading anything", async () => {
		const { routes, seen } = stubRoutes();
		const { url, token } = await bootConnector(true, "read-only", routes);

		const response = await post(
			url,
			token,
			JSON.stringify({ email: "ada@example.com", first_name: "Ada" }),
		);

		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ code: "read_only" });
		expect(seen).toEqual([]);

		const read = await fetch(`${url}${DOMAIN_LANE_BASE}/customers`, {
			headers: { "x-studio-token": token },
		});
		expect(read.status).toBe(200);
	});

	it("answers the read-only refusal before the body has been sent", async () => {
		const { routes, seen } = stubRoutes();
		const { url, token } = await bootConnector(true, "read-only-order", routes);

		let finish: (() => void) | undefined;
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode('{"email":"ada@exa'));
				finish = () => controller.close();
			},
			cancel() {
				finish = undefined;
			},
		});

		const init: StreamingRequestInit = {
			method: "POST",
			headers: { "x-studio-token": token, "content-type": "application/json" },
			body,
			duplex: "half",
		};
		const response = await fetch(`${url}${DOMAIN_LANE_BASE}/customers`, init);

		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ code: "read_only" });
		expect(seen).toEqual([]);
		finish?.();
	});

	it("names an unparseable body rather than reporting a broken instance", async () => {
		const { routes, seen } = stubRoutes();
		const { url, token } = await bootConnector(false, "bad-json", routes);

		const response = await post(url, token, "{not json");

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ code: "invalid_input" });
		expect(seen).toEqual([]);
	});

	it("refuses a body past the cap without buffering it", async () => {
		const { routes, seen } = stubRoutes();
		const { url, token } = await bootConnector(false, "huge", routes);

		const response = await post(
			url,
			token,
			JSON.stringify({
				email: "ada@example.com",
				first_name: "Ada",
				metadata: { note: "x".repeat(128 * 1024) },
			}),
		);

		expect(response.status).toBe(400);
		const body = errorResponseSchema.parse(await response.json());
		expect(body.code).toBe("invalid_input");
		expect(body.message).toMatch(/65536 bytes/);
		expect(seen).toEqual([]);
	});

	it("stops a chunked upload that declares no length at the cap", async () => {
		const { routes, seen } = stubRoutes();
		const { url, token } = await bootConnector(false, "huge-chunked", routes);

		const chunk = new TextEncoder().encode("x".repeat(8 * 1024));
		let sent = 0;
		const body = new ReadableStream<Uint8Array>({
			pull(controller) {
				if (sent >= 64) {
					controller.close();
					return;
				}
				sent += 1;
				controller.enqueue(chunk);
			},
		});

		const init: StreamingRequestInit = {
			method: "POST",
			headers: { "x-studio-token": token, "content-type": "application/json" },
			body,
			duplex: "half",
		};
		const response = await fetch(`${url}${DOMAIN_LANE_BASE}/customers`, init);

		expect(response.status).toBe(400);
		const refused = errorResponseSchema.parse(await response.json());
		expect(refused.code).toBe("invalid_input");
		expect(refused.message).toMatch(/65536 bytes/);
		expect(seen).toEqual([]);
	});

	it("tells a wrong verb apart from a wrong url", async () => {
		const { routes } = stubRoutes();
		const { url, token } = await bootConnector(false, "verbs", routes);

		const wrongVerb = await fetch(`${url}${DOMAIN_LANE_BASE}/customers`, {
			method: "PATCH",
			headers: { "x-studio-token": token, "content-type": "application/json" },
			body: "{}",
		});
		expect(wrongVerb.status).toBe(405);
		expect(wrongVerb.headers.get("allow")).toBe("GET, POST");
		expect(await wrongVerb.json()).toMatchObject({
			code: "method_not_allowed",
		});

		const wrongUrl = await fetch(`${url}${DOMAIN_LANE_BASE}/nothing`, {
			method: "POST",
			headers: { "x-studio-token": token, "content-type": "application/json" },
			body: "{}",
		});
		expect(wrongUrl.status).toBe(404);
		expect(await wrongUrl.json()).toMatchObject({ code: "unknown_route" });
	});

	it("advertises the mutating verbs to a hosted-origin preflight", async () => {
		const { routes } = stubRoutes();
		const { url } = await bootConnector(false, "preflight", routes);

		const preflight = await fetch(`${url}${DOMAIN_LANE_BASE}/customers`, {
			method: "OPTIONS",
			headers: {
				origin: "https://studio.acme.test",
				"access-control-request-method": "PUT",
				"access-control-request-headers": "x-studio-token, content-type",
			},
		});
		expect(preflight.headers.get("access-control-allow-methods")).toContain(
			"PUT",
		);
		expect(preflight.headers.get("access-control-allow-methods")).toContain(
			"DELETE",
		);
	});
});
