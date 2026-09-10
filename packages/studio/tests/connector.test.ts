import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { buildHandshake, startStudioConnector } from "../src/server/connector";
import { generatePairingToken } from "../src/server/security";
import { bootOnFreePort } from "./support/free-port";

const servers: Array<() => Promise<void>> = [];

afterEach(async () => {
	await Promise.all(servers.splice(0).map((stop) => stop()));
});

// Each test boots its connector on a fresh port inside the studio range.
// Sharing one port lets fetch's keep-alive pool hand a later test the socket
// it opened against the previous (now-stopped) server, which undici surfaces
// as UND_ERR_SOCKET; distinct ports mean distinct origins and fresh sockets.
// Probing for a free one (rather than counting up from the range floor) also
// keeps the suite green while a developer runs their own connector.

const bootConnector = async (
	readOnly = false,
	appName = "connector-test",
): Promise<{ url: string; token: string }> => {
	const token = generatePairingToken();
	const handshake = buildHandshake({
		connectorVersion: "0.0.0",
		apiVersion: "2026-08-27",
		appName,
		nodeEnv: "development",
		readOnly,
	});
	const server = await bootOnFreePort((port) =>
		startStudioConnector({
			port,
			token,
			handshake,
			// `/` serves the shell bundle wherever one is built, so these
			// cases aim at a root that never exists: what they are about is
			// the banner page the connector falls back to.
			shellRoot: join(tmpdir(), "senly-studio-absent-ui-bundle"),
		}),
	);
	servers.push(server.stop);
	return { url: server.url, token };
};

describe("studio connector", () => {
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
		// SAFETY: The connector serves this route as JSON; only two fields are
		// asserted, so the parsed body is read through a string-indexed view.
		const info = (await granted.json()) as Record<string, unknown>;
		expect(info.protocolVersion).toBe("1.0");
		expect(info.apiVersion).toBe("2026-08-27");
	});

	it("answers hosted-origin preflights with private-network access", async () => {
		const { url } = await bootConnector();
		const preflight = await fetch(`${url}/api/studio/handshake`, {
			method: "OPTIONS",
			headers: {
				origin: "https://studio.senly.app",
				"access-control-request-method": "GET",
				"access-control-request-headers": "x-studio-token",
			},
		});
		expect(preflight.status).toBe(204);
		expect(preflight.headers.get("access-control-allow-origin")).toBe(
			"https://studio.senly.app",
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
