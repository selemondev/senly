/**
 * The connector's reference surface: the two guarded api routes, and the
 * unguarded hosting of the reference SPA's bundle.
 *
 * The api routes are checked against the REAL lane wherever the real lane can
 * answer without a booted context — version listing and version validation
 * both can, and a context that never boots is itself a behaviour worth
 * pinning. A stub lane covers the one case the real one cannot reach here: a
 * generated document crossing the wire.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
	components: { schemas: {} },
};

const stubLane: ReferenceLane = {
	versions: () => VERSIONS,
	schema: async () => DOCUMENT,
	refresh: () => undefined,
};

const boot = async (options: {
	reference?: ReferenceLane;
	referenceAssets?: ReferenceAssets;
}): Promise<{ url: string; token: string }> => {
	const token = generatePairingToken();
	const server = await bootOnFreePort((port) =>
		startStudioConnector({
			port,
			token,
			handshake: buildHandshake({
				connectorVersion: "0.0.0",
				apiVersion: "2026-08-27",
				appName: "reference-routes-test",
				nodeEnv: "development",
				readOnly: true,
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
	// SAFETY: the lane answers JSON; only the error envelope is read here.
	return (await response.json()) as { code?: string; message?: string };
};

const buildBundle = (): string => {
	const parent = mkdtempSync(join(tmpdir(), "senly-reference-"));
	temporaryRoots.push(parent);
	// The traversal target: a real file one level above the bundle root, so a
	// passing escape would be observable rather than a 404 either way.
	writeFileSync(join(parent, "secret.txt"), "secret");

	const root = join(parent, "dist");
	mkdirSync(join(root, "assets"), { recursive: true });
	writeFileSync(join(root, "index.html"), "<!doctype html><title>ref</title>");
	writeFileSync(join(root, "assets", "app-a1b2.js"), "export const ref = 1;\n");
	return root;
};

describe("studio reference api routes", () => {
	// The real lane, handed a context that never boots: version listing and
	// validation still answer, generation degrades.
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
					origin: "https://studio.senly.app",
				},
			},
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("access-control-allow-origin")).toBe(
			"https://studio.senly.app",
		);
		// SAFETY: the lane answers its own contract shape.
		const body = (await response.json()) as ApiVersionList;
		expect(body.versions).toContain("2026-08-27");
		// The instance pins 2026-08-27, so that is the version the reference
		// opens on — not whatever the registry considers newest.
		expect(body.current).toBe("2026-08-27");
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
			`${served.url}${REFERENCE_LANE_BASE}/schema?version=2026-08-27`,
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
		// No x-studio-token here on purpose: a browser fetching html and
		// scripts cannot send one, so the asset lane must not ask for it.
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
		// Percent-encoded, because the URL parser collapses literal `..`
		// segments before any handler sees them.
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
