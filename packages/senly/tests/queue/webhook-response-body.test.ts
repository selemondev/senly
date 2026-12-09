import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";

import { describe, expect, test } from "vitest";

import {
	readWebhookResponse,
	storedWebhookResponseBody,
} from "@/core/queue/workers/webhook-request";

const answerFrom = async (body: string): Promise<string> => {
	const server = createServer((_request, response) => {
		response.writeHead(200, { "content-type": "text/plain" });
		response.end(body);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	try {
		// SAFETY: server.listen bound an IPv4 socket on 127.0.0.1, so server.address() returns an AddressInfo.
		const { port } = server.address() as AddressInfo;
		const response = await new Promise<Response>((resolve, reject) => {
			request({ host: "127.0.0.1", port, method: "POST" }, (message) => {
				readWebhookResponse(message).then(resolve, reject);
			})
				.on("error", reject)
				.end("{}");
		});
		return await response.text();
	} finally {
		server.close();
	}
};

describe("stored webhook response body", () => {
	test("keeps the first 4,096 characters of a 10,000-character answer", () => {
		const answer = `${"a".repeat(4_096)}${"b".repeat(5_904)}`;

		const stored = storedWebhookResponseBody(answer);

		expect(stored).toHaveLength(4_096);
		expect(stored).toBe("a".repeat(4_096));
	});

	test("keeps an answer of exactly 4,096 characters whole", () => {
		expect(storedWebhookResponseBody("x".repeat(4_096))).toBe(
			"x".repeat(4_096),
		);
	});

	test("stores an empty answer as null", () => {
		expect(storedWebhookResponseBody("")).toBeNull();
	});

	test("a receiver answering 10,000 characters reaches the log as 4,096", async () => {
		const answer = await answerFrom("z".repeat(10_000));

		expect(answer).toHaveLength(10_000);
		expect(storedWebhookResponseBody(answer)).toHaveLength(4_096);
	});

	test("a receiver answering 200 KiB is read up to 64 KiB", async () => {
		const answer = await answerFrom("z".repeat(200 * 1024));

		expect(answer.length).toBeGreaterThanOrEqual(64 * 1024);
		expect(answer.length).toBeLessThan(200 * 1024);
	});
});
