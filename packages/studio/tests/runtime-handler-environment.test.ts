import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createStudioHandler } from "../src/runtime";

afterEach(() => {
	vi.unstubAllEnvs();
});

const handshakeOf = async (readOnlyOption?: boolean) => {
	const handler = createStudioHandler({
		instance: {
			options: { appName: "runtime-env", version: "2026-08-27", database: {} },
			handler: () => {},
		},
		token: "runtime-token-0123456789",
		...(readOnlyOption === undefined ? {} : { readOnly: readOnlyOption }),
	});
	const server = createServer((request, response) => {
		void handler(request, response);
	});
	const listening = Promise.withResolvers<void>();
	server.listen(0, "127.0.0.1", () => listening.resolve());
	await listening.promise;
	try {
		// SAFETY: a TCP server listening on a port reports an AddressInfo.
		const { port } = server.address() as AddressInfo;
		const served = await fetch(
			`http://127.0.0.1:${port}/api/studio/handshake`,
			{
				headers: { "x-studio-token": "runtime-token-0123456789" },
			},
		);
		// SAFETY: the handshake route answers the HandshakeInfo JSON object.
		const envelope = (await served.json()) as {
			environment?: string;
			readOnly?: boolean;
			appName?: string;
		};
		return {
			environment: envelope.environment,
			readOnly: envelope.readOnly,
			appName: envelope.appName,
		};
	} finally {
		const closed = Promise.withResolvers<void>();
		server.close(() => closed.resolve());
		await closed.promise;
	}
};

describe("createStudioHandler", () => {
	it("serves a read-only production Studio when the process runs with NODE_ENV=production and no readOnly option", async () => {
		vi.stubEnv("NODE_ENV", "production");
		expect(await handshakeOf()).toMatchObject({
			environment: "production",
			readOnly: true,
		});
	});

	it("serves a read-only production Studio when NODE_ENV is unset", async () => {
		vi.stubEnv("NODE_ENV", undefined);
		expect(await handshakeOf()).toMatchObject({
			environment: "production",
			readOnly: true,
		});
	});

	it("serves a writable development Studio when NODE_ENV=development", async () => {
		vi.stubEnv("NODE_ENV", "development");
		expect(await handshakeOf()).toMatchObject({
			environment: "development",
			readOnly: false,
			appName: "runtime-env",
		});
	});

	it("serves a read-only development Studio when readOnly is true", async () => {
		vi.stubEnv("NODE_ENV", "development");
		expect(await handshakeOf(true)).toMatchObject({
			environment: "development",
			readOnly: true,
		});
	});

	it("keeps a production Studio read-only when readOnly is false", async () => {
		vi.stubEnv("NODE_ENV", "production");
		expect(await handshakeOf(false)).toMatchObject({
			environment: "production",
			readOnly: true,
		});
	});
});
