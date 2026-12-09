import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createStudioHandler } from "../src/runtime";
import type { StudioHandlerOptions } from "../src/runtime";
import { StudioEnvironmentError } from "../src/server/handshake";

afterEach(() => {
	vi.unstubAllEnvs();
});

const handshakeOf = async (readOnlyOption?: boolean) => {
	const options: StudioHandlerOptions = {
		instance: {
			options: { appName: "runtime-env", version: "2026-11-26", database: {} },
			handler: () => {},
		},
		token: "runtime-token-0123456789",
	};
	if (readOnlyOption !== undefined) {
		options.readOnly = readOnlyOption;
	}
	const handler = createStudioHandler(options);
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
	it("refuses to create a handler unless NODE_ENV is development or dev", () => {
		const refusals = ["production", "test", "staging", undefined].map(
			(nodeEnv) => {
				vi.stubEnv("NODE_ENV", nodeEnv);
				try {
					createStudioHandler({
						instance: {
							options: {
								appName: "runtime-env",
								version: "2026-11-26",
								database: {},
							},
							handler: () => {},
						},
						token: "runtime-token-0123456789",
					});
					return "created";
				} catch (error) {
					return error instanceof StudioEnvironmentError
						? error.message
						: "other";
				}
			},
		);

		expect(refusals).toEqual([
			"Senly Studio runs only in development. NODE_ENV is 'production'; set NODE_ENV=development to start Studio.",
			"Senly Studio runs only in development. NODE_ENV is 'test'; set NODE_ENV=development to start Studio.",
			"Senly Studio runs only in development. NODE_ENV is 'staging'; set NODE_ENV=development to start Studio.",
			"Senly Studio runs only in development. NODE_ENV is unset; set NODE_ENV=development to start Studio.",
		]);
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
});
