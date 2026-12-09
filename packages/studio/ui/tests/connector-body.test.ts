import { afterEach, describe, expect, it, vi } from "vitest";

import type { ConnectorClient } from "../src/lib/connector";
import {
	ConnectorError,
	createConnectorClient,
	PROTOCOL_VERSION,
} from "../src/lib/connector";
import { createDatabaseClient } from "../src/lib/database-client";
import { createDomainClient } from "../src/lib/domain-client";
import { createJobsClient } from "../src/lib/jobs-client";

const PAIRING = { token: "tok-abcdef0123456789", port: 4983 };

const CONNECTOR: ConnectorClient = {
	id: "4983:tok-abcd",
	baseUrl: "http://127.0.0.1:4983",
	target: "http://127.0.0.1:4983",
	handshake: () => Promise.reject(new Error("lane calls never handshake")),
};

const answerWith = (
	body: BodyInit,
	contentType: string,
	status = 200,
): void => {
	vi.stubGlobal("fetch", () =>
		Promise.resolve(
			new Response(body, {
				status,
				headers: { "content-type": contentType },
			}),
		),
	);
};

const streamThatFails = (failure: Error): ReadableStream<Uint8Array> =>
	new ReadableStream({
		start(controller) {
			controller.enqueue(new TextEncoder().encode('{"connectorVersion":'));
			controller.error(failure);
		},
	});

const rejection = async <T>(promise: Promise<T>): Promise<Error> => {
	try {
		await promise;
	} catch (thrown) {
		if (thrown instanceof Error) return thrown;
		throw new Error(`expected an Error rejection, got ${String(thrown)}`);
	}
	throw new Error("the request resolved");
};

const handshake = () => createConnectorClient(PAIRING).handshake();

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("handshake body", () => {
	it("treats an HTML 2xx page as no connector at the address", async () => {
		answerWith("<!doctype html><title>Another server</title>", "text/html");

		const error = await rejection(handshake());

		expect(error).toBeInstanceOf(ConnectorError);
		expect(error).toMatchObject({ kind: "unreachable" });
	});

	it("treats a JSON body cut off mid-value as no connector", async () => {
		answerWith(
			'{"connectorVersion":"0.1.0","protocolVersion":"1.',
			"application/json",
		);

		const error = await rejection(handshake());

		expect(error).toBeInstanceOf(ConnectorError);
		expect(error).toMatchObject({ kind: "unreachable" });
	});

	it("treats an empty 2xx body as no connector", async () => {
		answerWith("", "application/json");

		const error = await rejection(handshake());

		expect(error).toBeInstanceOf(ConnectorError);
		expect(error).toMatchObject({ kind: "unreachable" });
	});

	it("treats a body stream that breaks mid-read as no connector", async () => {
		answerWith(
			streamThatFails(new TypeError("network error")),
			"application/json",
		);

		const error = await rejection(handshake());

		expect(error).toBeInstanceOf(ConnectorError);
		expect(error).toMatchObject({ kind: "unreachable" });
	});

	it("passes an abort during the body read through untouched", async () => {
		const abort = new DOMException("The operation was aborted.", "AbortError");
		answerWith(streamThatFails(abort), "application/json");

		const error = await rejection(handshake());

		expect(error).toBe(abort);
	});

	it("reports JSON of the wrong shape as a protocol mismatch", async () => {
		answerWith(JSON.stringify({ hello: "world" }), "application/json");

		const error = await rejection(handshake());

		expect(error).toBeInstanceOf(ConnectorError);
		expect(error).toMatchObject({ kind: "protocol" });
	});

	it("treats a handshake status other than 401 or 403 as no connector", async () => {
		answerWith("<!doctype html><title>Bad gateway</title>", "text/html", 502);

		const error = await rejection(handshake());

		expect(error).toBeInstanceOf(ConnectorError);
		expect(error).toMatchObject({
			kind: "unreachable",
			status: 502,
			message:
				"http://127.0.0.1:4983 answered 502 for /api/studio/handshake, so it is not a Senly connector.",
		});
	});

	it("resolves a well-formed handshake", async () => {
		const valid = {
			connectorVersion: "0.1.0",
			protocolVersion: PROTOCOL_VERSION,
			apiVersion: "2026-01-01",
			appName: "shop",
			environment: "development",
			readOnly: false,
		};
		answerWith(JSON.stringify(valid), "application/json");

		await expect(handshake()).resolves.toEqual(valid);
	});
});

describe("lane bodies", () => {
	const lanes: [string, () => Promise<void>][] = [
		[
			"database",
			async () => {
				await createDatabaseClient(CONNECTOR, PAIRING).fetchSchemaSnapshot();
			},
		],
		[
			"domain",
			async () => {
				await createDomainClient(CONNECTOR, PAIRING).fetchOverview();
			},
		],
		[
			"jobs",
			async () => {
				await createJobsClient(CONNECTOR, PAIRING).fetchOverview();
			},
		],
	];

	it.each(lanes)(
		"the %s lane treats an HTML 2xx page as no connector",
		async (_lane, call) => {
			answerWith("<!doctype html><title>Another server</title>", "text/html");

			const error = await rejection(call());

			expect(error).toBeInstanceOf(ConnectorError);
			expect(error).toMatchObject({ kind: "unreachable" });
		},
	);
});
