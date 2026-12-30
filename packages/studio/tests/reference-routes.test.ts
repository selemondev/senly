import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DEFAULT_VERSION } from "@senly/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createReferenceLane } from "../src/lanes/reference";
import type { ReferenceLane } from "../src/lanes/reference";
import {
	REFERENCE_APP_BASE,
	REFERENCE_LANE_BASE,
} from "../src/lanes/reference/contract";
import type {
	ApiVersionList,
	OpenApiDocument,
} from "../src/lanes/reference/contract";
import { buildHandshake, startStudioConnector } from "../src/server/connector";
import { generatePairingToken } from "../src/server/security";
import {
	createReferenceAssets,
	REFERENCE_BUILD_COMMAND,
} from "../src/server/static";
import type { ReferenceAssets } from "../src/server/static";
import { bootOnFreePort } from "./support/free-port";

const servers: Array<() => Promise<void>> = [];
const temporaryRoots: string[] = [];

afterAll(async () => {
	await Promise.all(servers.splice(0).map((stop) => stop()));
	for (const root of temporaryRoots.splice(0)) {
		rmSync(root, { recursive: true, force: true });
	}
});

const VERSIONS: ApiVersionList = {
	versions: ["2026-08-27", "2027-01-15"],
	current: "2026-08-27",
};

const DOCUMENT: OpenApiDocument = {
	openapi: "3.1.0",
	info: {
		title: "Senly API",
		version: VERSIONS.current,
		description: "Payments for Africa.",
		"x-senly-api-version": VERSIONS.current,
	},
	servers: [{ url: "http://127.0.0.1:3000/api/senly" }],
	tags: [{ name: "Customers", description: "Customer objects." }],
	paths: {
		"/customers": { get: { operationId: "listCustomers" } },
	},
	webhooks: {},
	components: { schemas: {} },
};

const stubLane: ReferenceLane = {
	versions: () => VERSIONS,
	schema: async () => DOCUMENT,
	playground: async () => ({ authorization: null, expiresAt: null }),
	refresh: () => undefined,
};

const boot = async (options: {
	reference?: ReferenceLane;
	referenceAssets?: ReferenceAssets;
	readOnly?: boolean;
}): Promise<{ url: string; token: string }> => {
	const token = generatePairingToken();
	const server = await bootOnFreePort((port) =>
		startStudioConnector({
			hostedOrigin: "https://studio.acme.test",
			port,
			token,
			handshake: buildHandshake({
				connectorVersion: "0.0.0",
				apiVersion: "2026-08-27",
				appName: "reference-routes-test",
				nodeEnv: "development",
				readOnly: options.readOnly ?? true,
				testClocks: false,
				billingTimeZone: "Africa/Nairobi",
			}),
			reference: options.reference,
			referenceAssets: options.referenceAssets,
		}),
	);
	servers.push(server.stop);
	return { url: server.url, token };
};

const laneBody = async (
	response: Response,
): Promise<{ code?: string; message?: string }> => {
	// SAFETY: studio reference error responses serialize a JSON object with code and message.
	return (await response.json()) as { code?: string; message?: string };
};

const buildBundle = (): string => {
	const parent = mkdtempSync(join(tmpdir(), "senly-reference-"));
	temporaryRoots.push(parent);
	writeFileSync(join(parent, "secret.txt"), "secret");

	const root = join(parent, "dist");
	mkdirSync(join(root, "assets"), { recursive: true });
	writeFileSync(join(root, "index.html"), "<!doctype html><title>ref</title>");
	writeFileSync(join(root, "assets", "app-a1b2.js"), "export const ref = 1;\n");
	return root;
};

describe("studio reference api routes", () => {
	const realLane = createReferenceLane({
		ctxPromise: Promise.reject(new Error("context never booted")),
		options: { pinnedVersion: "2026-08-27" },
	});

	let served: { url: string; token: string };
	let stubbed: { url: string; token: string };
	let bare: { url: string; token: string };

	beforeAll(async () => {
		served = await boot({ reference: realLane });
		stubbed = await boot({ reference: stubLane });
		bare = await boot({});
	});

	it("requires the pairing token and an allowed origin", async () => {
		const anonymous = await fetch(
			`${served.url}${REFERENCE_LANE_BASE}/versions`,
		);
		expect(anonymous.status).toBe(401);

		const foreign = await fetch(
			`${served.url}${REFERENCE_LANE_BASE}/versions`,
			{
				headers: {
					"x-studio-token": served.token,
					origin: "https://evil.example",
				},
			},
		);
		expect(foreign.status).toBe(403);
	});

	it("lists the registered versions and echoes the allowlisted origin", async () => {
		const response = await fetch(
			`${served.url}${REFERENCE_LANE_BASE}/versions`,
			{
				headers: {
					"x-studio-token": served.token,
					origin: "https://studio.acme.test",
				},
			},
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("access-control-allow-origin")).toBe(
			"https://studio.acme.test",
		);
		// SAFETY: GET /api/studio/reference/versions answers a JSON-serialized ApiVersionList on HTTP 200.
		const body = (await response.json()) as ApiVersionList;
		expect(body.versions).toContain("2026-11-26");
		expect(body.versions).toContain(DEFAULT_VERSION);
		expect(body.current).toBe(DEFAULT_VERSION);
	});

	it("rejects a version the schema registry does not know", async () => {
		const response = await fetch(
			`${served.url}${REFERENCE_LANE_BASE}/schema?version=1999-01-01`,
			{ headers: { "x-studio-token": served.token } },
		);

		expect(response.status).toBe(400);
		const body = await laneBody(response);
		expect(body.code).toBe("invalid_version");
		expect(body.message).toContain("1999-01-01");
	});

	it("degrades to no_reference when the instance context never booted", async () => {
		const response = await fetch(
			`${served.url}${REFERENCE_LANE_BASE}/schema?version=2026-11-26`,
			{ headers: { "x-studio-token": served.token } },
		);

		expect(response.status).toBe(501);
		const body = await laneBody(response);
		expect(body.code).toBe("no_reference");
		expect(body.message).toContain("context never booted");
	});

	it("serves the generated document", async () => {
		const response = await fetch(
			`${stubbed.url}${REFERENCE_LANE_BASE}/schema`,
			{ headers: { "x-studio-token": stubbed.token } },
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual(DOCUMENT);
	});

	it("answers 501 when the connector has no reference lane", async () => {
		const response = await fetch(`${bare.url}${REFERENCE_LANE_BASE}/versions`, {
			headers: { "x-studio-token": bare.token },
		});

		expect(response.status).toBe(501);
		expect((await laneBody(response)).code).toBe("no_reference");
	});

	it("refuses anything but GET, and still 404s unknown lane paths", async () => {
		const posted = await fetch(`${stubbed.url}${REFERENCE_LANE_BASE}/schema`, {
			method: "POST",
			headers: { "x-studio-token": stubbed.token },
		});
		const unknown = await fetch(`${stubbed.url}${REFERENCE_LANE_BASE}/nope`, {
			headers: { "x-studio-token": stubbed.token },
		});

		expect(posted.status).toBe(405);
		expect((await laneBody(posted)).code).toBe("method_not_allowed");
		expect(unknown.status).toBe(404);
	});
});

describe("studio reference bundle hosting", () => {
	let root: string;
	let hosted: { url: string; token: string };
	let unbuilt: { url: string; token: string };
	let unbuiltRoot: string;

	beforeAll(async () => {
		root = buildBundle();
		unbuiltRoot = join(root, "not-built-yet");
		hosted = await boot({
			reference: stubLane,
			referenceAssets: createReferenceAssets({ root }),
		});
		unbuilt = await boot({
			reference: stubLane,
			referenceAssets: createReferenceAssets({ root: unbuiltRoot }),
		});
	});

	it("serves the bundle without a pairing token", async () => {
		const page = await fetch(`${hosted.url}${REFERENCE_APP_BASE}/`);
		const script = await fetch(
			`${hosted.url}${REFERENCE_APP_BASE}/assets/app-a1b2.js`,
		);

		expect(page.status).toBe(200);
		expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
		expect(await page.text()).toContain("<title>ref</title>");

		expect(script.status).toBe(200);
		expect(script.headers.get("content-type")).toBe(
			"text/javascript; charset=utf-8",
		);
		expect(script.headers.get("cache-control")).toBe(
			"public, max-age=31536000, immutable",
		);
	});

	it("redirects the mount point to its trailing slash", async () => {
		const response = await fetch(`${hosted.url}${REFERENCE_APP_BASE}`, {
			redirect: "manual",
		});

		expect(response.status).toBe(308);
		expect(response.headers.get("location")).toBe(`${REFERENCE_APP_BASE}/`);
	});

	it("falls back to index.html for client routes but 404s a missing asset", async () => {
		const route = await fetch(
			`${hosted.url}${REFERENCE_APP_BASE}/customers/create-a-customer`,
		);
		const missing = await fetch(
			`${hosted.url}${REFERENCE_APP_BASE}/assets/gone-c3d4.js`,
		);

		expect(route.status).toBe(200);
		expect(await route.text()).toContain("<title>ref</title>");
		expect(missing.status).toBe(404);
	});

	it("refuses a path that escapes the bundle root", async () => {
		const escaped = await fetch(
			`${hosted.url}${REFERENCE_APP_BASE}/%2e%2e%2fsecret.txt`,
		);
		expect(escaped.status).toBe(403);

		const assets = createReferenceAssets({ root });
		const direct = await assets.serve(
			`${REFERENCE_APP_BASE}/..%2f..%2fetc%2fpasswd`,
		);
		const absolute = await assets.serve(`${REFERENCE_APP_BASE}//etc/passwd`);
		expect(direct.status).toBe(403);
		expect(absolute.status).toBe(403);
	});

	it("names the build command when the bundle is absent", async () => {
		const response = await fetch(`${unbuilt.url}${REFERENCE_APP_BASE}/`);

		expect(response.status).toBe(503);
		const body = await response.text();
		expect(body).toContain(REFERENCE_BUILD_COMMAND);
		expect(body).toContain(unbuiltRoot);
	});
});

describe("studio reference playground proxy", () => {
	let writable: { url: string; token: string };
	let readOnly: { url: string; token: string };
	let received: Array<{
		method: string;
		url: string;
		origin: string | null;
		referer: string | null;
		studioToken: string | null;
		authorization: string | null;
		body: string;
	}>;

	beforeAll(async () => {
		received = [];
		const handler = async (request: Request): Promise<Response> => {
			const url = new URL(request.url);
			const body =
				request.method === "GET" || request.method === "HEAD"
					? ""
					: await request.text();
			received.push({
				method: request.method,
				url: request.url,
				origin: request.headers.get("origin"),
				referer: request.headers.get("referer"),
				studioToken: request.headers.get("x-studio-token"),
				authorization: request.headers.get("authorization"),
				body,
			});
			if (url.pathname.endsWith("/events/stream")) {
				const encoder = new TextEncoder();
				const stream = new ReadableStream<Uint8Array>({
					start(controller) {
						controller.enqueue(
							encoder.encode('event: connected\ndata: {"ok":true}\n\n'),
						);
						controller.close();
					},
				});
				return new Response(stream, {
					status: 200,
					headers: { "content-type": "text/event-stream" },
				});
			}
			return Response.json(
				{ ok: true, method: request.method, path: url.pathname, body },
				{
					status: request.method === "POST" ? 201 : 200,
					headers: { "x-request-id": "req_proxy_test" },
				},
			);
		};

		const writableLane = createReferenceLane({
			ctxPromise: Promise.reject(new Error("unused")),
			handler,
			options: { pinnedVersion: "2026-08-27", readOnly: false },
		});
		const readOnlyLane = createReferenceLane({
			ctxPromise: Promise.reject(new Error("unused")),
			handler,
			options: { pinnedVersion: "2026-08-27", readOnly: true },
		});

		writable = await boot({ reference: writableLane, readOnly: false });
		readOnly = await boot({ reference: readOnlyLane, readOnly: true });
	});

	it("answers hosted-origin preflights for playground requests", async () => {
		const preflight = await fetch(
			`${writable.url}${REFERENCE_LANE_BASE}/proxy?url=${encodeURIComponent("http://127.0.0.1:4020/api/billing/customers")}`,
			{
				method: "OPTIONS",
				headers: {
					origin: "https://studio.acme.test",
					"access-control-request-method": "PATCH",
					"access-control-request-headers":
						"authorization, x-studio-token, idempotency-key",
				},
			},
		);

		expect(preflight.status).toBe(204);
		expect(preflight.headers.get("access-control-allow-origin")).toBe(
			"https://studio.acme.test",
		);
		expect(preflight.headers.get("access-control-allow-private-network")).toBe(
			"true",
		);
		expect(preflight.headers.get("access-control-allow-methods")).toContain(
			"PATCH",
		);
		expect(preflight.headers.get("access-control-allow-headers")).toContain(
			"authorization",
		);
		expect(preflight.headers.get("access-control-allow-headers")).toContain(
			"idempotency-key",
		);
	});

	it("dispatches GET and POST requests in-process without browser origin headers", async () => {
		const target = "http://127.0.0.1:4020/api/billing/customers?limit=5";
		const getRes = await fetch(
			`${writable.url}${REFERENCE_LANE_BASE}/proxy?url=${encodeURIComponent(target)}`,
			{
				headers: {
					origin: "https://studio.acme.test",
					referer: "https://studio.acme.test/reference/",
					"x-studio-token": writable.token,
					authorization: "Bearer sp1.9999999999.sig",
				},
			},
		);

		expect(getRes.status).toBe(200);
		expect(getRes.headers.get("access-control-allow-origin")).toBe(
			"https://studio.acme.test",
		);
		expect(getRes.headers.get("x-request-id")).toBe("req_proxy_test");
		expect(getRes.headers.get("access-control-expose-headers")).toContain(
			"x-request-id",
		);
		expect(await getRes.json()).toMatchObject({
			ok: true,
			method: "GET",
			path: "/api/billing/customers",
		});

		const postRes = await fetch(
			`${writable.url}${REFERENCE_LANE_BASE}/proxy?url=${encodeURIComponent("http://127.0.0.1:4020/api/billing/customers")}`,
			{
				method: "POST",
				headers: {
					origin: "https://studio.acme.test",
					"x-studio-token": writable.token,
					"content-type": "application/json",
					authorization: "Bearer sp1.9999999999.sig",
				},
				body: JSON.stringify({ email: "alex@example.com" }),
			},
		);

		expect(postRes.status).toBe(201);
		expect(await postRes.json()).toMatchObject({
			ok: true,
			method: "POST",
			body: '{"email":"alex@example.com"}',
		});

		expect(received[0]).toMatchObject({
			method: "GET",
			url: target,
			origin: null,
			referer: null,
			studioToken: null,
			authorization: "Bearer sp1.9999999999.sig",
		});
	});

	it("streams event-stream responses through the proxy", async () => {
		const res = await fetch(
			`${writable.url}${REFERENCE_LANE_BASE}/proxy?url=${encodeURIComponent("http://127.0.0.1:4020/api/billing/events/stream")}`,
			{
				headers: {
					origin: "https://studio.acme.test",
					"x-studio-token": writable.token,
				},
			},
		);

		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("text/event-stream");
		expect(await res.text()).toBe('event: connected\ndata: {"ok":true}\n\n');
	});

	it("refuses mutations in read-only mode and invalid target urls", async () => {
		const denied = await fetch(
			`${readOnly.url}${REFERENCE_LANE_BASE}/proxy?url=${encodeURIComponent("http://127.0.0.1:4020/api/billing/customers")}`,
			{
				method: "POST",
				headers: { "x-studio-token": readOnly.token },
				body: "{}",
			},
		);
		expect(denied.status).toBe(403);
		expect(await laneBody(denied)).toMatchObject({ code: "read_only" });

		const invalid = await fetch(
			`${writable.url}${REFERENCE_LANE_BASE}/proxy?url=javascript:alert(1)`,
			{ headers: { "x-studio-token": writable.token } },
		);
		expect(invalid.status).toBe(400);
		expect(await laneBody(invalid)).toMatchObject({ code: "invalid_target" });

		const unauthed = await fetch(
			`${writable.url}${REFERENCE_LANE_BASE}/proxy?url=${encodeURIComponent("http://127.0.0.1:4020/api/billing/customers")}`,
		);
		expect(unauthed.status).toBe(401);
	});
});
