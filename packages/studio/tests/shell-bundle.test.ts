import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { REFERENCE_APP_BASE } from "../src/lanes/reference/contract";
import { buildHandshake, startStudioConnector } from "../src/server/connector";
import { generatePairingToken } from "../src/server/security";
import {
	createShellAssets,
	defaultShellRoot,
	SHELL_BUILD_COMMAND,
} from "../src/server/shell-bundle";
import { createReferenceAssets } from "../src/server/static";
import { bootOnFreePort } from "./support/free-port";

const temporaryRoots: string[] = [];

afterAll(() => {
	for (const root of temporaryRoots.splice(0)) {
		rmSync(root, { recursive: true, force: true });
	}
});

const APP_NAME = "shell-bundle-test";

type Connector = { url: string; token: string; stop(): Promise<void> };

const boot = async (options: {
	shellRoot: string;
	referenceRoot?: string;
}): Promise<Connector> => {
	const token = generatePairingToken();
	const server = await bootOnFreePort((port) =>
		startStudioConnector({
			port,
			token,
			handshake: buildHandshake({
				connectorVersion: "0.0.0",
				apiVersion: "2026-11-26",
				appName: APP_NAME,
				nodeEnv: "development",
				readOnly: true,
				testClocks: false,
				billingTimeZone: "Africa/Nairobi",
			}),
			shellRoot: options.shellRoot,
			referenceAssets:
				options.referenceRoot === undefined
					? undefined
					: createReferenceAssets({ root: options.referenceRoot }),
		}),
	);
	return { url: server.url, token, stop: server.stop };
};

const buildBundle = (marker: string): string => {
	const parent = mkdtempSync(join(tmpdir(), "senly-shell-"));
	temporaryRoots.push(parent);
	writeFileSync(join(parent, "secret.txt"), "secret");

	const root = join(parent, "dist");
	mkdirSync(join(root, "assets"), { recursive: true });
	writeFileSync(
		join(root, "index.html"),
		`<!doctype html>\n<html lang="en">\n\t<head>\n\t\t<title>${marker}</title>\n\t\t<script type="module" src="./assets/index-a1b2.js"></script>\n\t</head>\n\t<body><div id="root"></div></body>\n</html>\n`,
	);
	writeFileSync(
		join(root, "assets", "index-a1b2.js"),
		"export const shell = 1;\n",
	);
	writeFileSync(
		join(root, "assets", "index-a1b2.css"),
		":root { color: red }\n",
	);
	return root;
};

describe("a built studio shell bundle", () => {
	const root = buildBundle("shell-fixture");
	let hosted: Connector;

	beforeAll(async () => {
		hosted = await boot({
			shellRoot: root,
			referenceRoot: buildBundle("reference-fixture"),
		});
	});

	afterAll(async () => {
		await hosted.stop();
	});

	it("serves the built shell at the root without a pairing token", async () => {
		const page = await fetch(`${hosted.url}/`);
		const body = await page.text();

		expect(page.status).toBe(200);
		expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
		expect(page.headers.get("cache-control")).toBe("no-store");
		expect(body).toContain("<title>shell-fixture</title>");
		expect(body).not.toContain(APP_NAME);
	});

	it("serves hashed assets with their content type and an immutable cache", async () => {
		const script = await fetch(`${hosted.url}/assets/index-a1b2.js`);
		const style = await fetch(`${hosted.url}/assets/index-a1b2.css`);

		expect(script.status).toBe(200);
		expect(script.headers.get("content-type")).toBe(
			"text/javascript; charset=utf-8",
		);
		expect(script.headers.get("cache-control")).toBe(
			"public, max-age=31536000, immutable",
		);
		expect(await script.text()).toContain("export const shell");

		expect(style.headers.get("content-type")).toBe("text/css; charset=utf-8");
	});

	it("falls back to the shell for a client route, with assets pinned to the root", async () => {
		const route = await fetch(`${hosted.url}/customers/123`);
		const body = await route.text();

		expect(route.status).toBe(200);
		expect(route.headers.get("content-type")).toBe("text/html; charset=utf-8");
		expect(body).toContain("<title>shell-fixture</title>");
		expect(body).toContain('<base href="/" />');
		expect(route.headers.get("content-length")).toBe(
			String(Buffer.byteLength(body)),
		);
	});

	it("404s a missing asset instead of answering html under a script url", async () => {
		const missing = await fetch(`${hosted.url}/assets/gone-c3d4.js`);

		expect(missing.status).toBe(404);
		expect(missing.headers.get("content-type")).toBe(
			"text/plain; charset=utf-8",
		);
	});

	it("refuses a path that escapes the bundle root", async () => {
		const escaped = await fetch(`${hosted.url}/%2e%2e%2fsecret.txt`);
		expect(escaped.status).toBe(403);

		const assets = createShellAssets({ root, shellHtml: "<main></main>" });
		const direct = await assets.serve("/..%2f..%2fetc%2fpasswd");
		const absolute = await assets.serve("//etc/passwd");
		expect(direct.status).toBe(403);
		expect(absolute.status).toBe(403);
	});

	it("refuses a write to the asset routes", async () => {
		const posted = await fetch(`${hosted.url}/`, { method: "POST" });

		expect(posted.status).toBe(405);
		expect(posted.headers.get("allow")).toBe("GET, HEAD");
	});

	it("keeps the api lanes ahead of the static mount", async () => {
		const handshake = await fetch(`${hosted.url}/api/studio/handshake`, {
			headers: { "x-studio-token": hosted.token },
		});
		const guarded = await fetch(`${hosted.url}/api/studio/database/schema`, {
			headers: { "x-studio-token": hosted.token },
		});

		expect(handshake.status).toBe(200);
		expect(handshake.headers.get("content-type")).toBe("application/json");
		expect(guarded.status).toBe(501);
		// SAFETY: guarded studio routes return a JSON error envelope containing code on HTTP 501.
		const envelope = (await guarded.json()) as { code?: string };
		expect(envelope.code).toBe("no_sql_access");
	});

	it("never answers html for an unknown api path", async () => {
		const unknown = await fetch(`${hosted.url}/api/studio/nope`);
		const body = await unknown.text();

		expect(unknown.status).toBe(404);
		expect(unknown.headers.get("content-type")).toBe("application/json");
		expect(JSON.parse(body)).toEqual({
			code: "unknown_route",
			message: "no studio route answers /api/studio/nope.",
		});
	});

	it("leaves /reference/ to the reference mount", async () => {
		const reference = await fetch(`${hosted.url}${REFERENCE_APP_BASE}/`);
		const body = await reference.text();

		expect(reference.status).toBe(200);
		expect(body).toContain("<title>reference-fixture</title>");
	});
});

describe("a studio shell bundle that has not been built", () => {
	const unbuiltRoot = join(buildBundle("shell-fixture"), "not-built-yet");
	let unbuilt: Connector;

	beforeAll(async () => {
		unbuilt = await boot({ shellRoot: unbuiltRoot });
	});

	afterAll(async () => {
		await unbuilt.stop();
	});

	it("keeps the banner page at the root and names the build command", async () => {
		const page = await fetch(`${unbuilt.url}/`);
		const body = await page.text();

		expect(page.status).toBe(200);
		expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
		expect(body).toContain(APP_NAME);
		expect(body).toContain("DEVELOPMENT");
		expect(body).toContain(SHELL_BUILD_COMMAND);
		expect(body).toContain(unbuiltRoot);
	});

	it("keeps the banner page for client routes but 404s assets", async () => {
		const route = await fetch(`${unbuilt.url}/customers/123`);
		const asset = await fetch(`${unbuilt.url}/assets/index-a1b2.js`);

		expect(route.status).toBe(200);
		expect(await route.text()).toContain(APP_NAME);
		expect(asset.status).toBe(404);
	});
});

describe("the default shell bundle root", () => {
	it("resolves against this package, not the cwd", () => {
		expect(defaultShellRoot()).toBe(
			resolve(import.meta.dirname, "..", "ui", "dist"),
		);
	});
});
