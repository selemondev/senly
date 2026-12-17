import { flushRuntimeLogs, initRuntimeLogger } from "@senly/logger";
import { describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import type { RateLimitResult } from "@/core/api/middlewares/rate-limit";
import { streamLogs } from "@/core/api/routes/logs/index";
import { emitEvent } from "@/core/api/utils/emit-events";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";

const passthrough = createPaymentMiddleware(
	async (): Promise<RateLimitResult> => ({}),
);
const rateLimiters: RateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
	validate: passthrough,
};

const context = partialFake<PaymentContext>({
	appName: "Billing",
	baseURL: "",
	tunnelURL: "",
	version: "2026-11-26",
	options: { version: "2026-11-26" },
	runtimeEvents: { emit: <T>(event: T) => event },
});

interface LogFrame {
	message?: string;
	event?: { type?: string; data?: { domain?: string } };
	domain?: string;
}

const logFrames = async (response: Response): Promise<LogFrame[]> => {
	const text = await response.text();
	const frames: LogFrame[] = [];
	for (const frame of text.split("\n\n")) {
		if (!frame.includes("event: log\n")) continue;
		// SAFETY: SSE log frames serialize JSON payloads produced by the runtime logger.
		const parsed = JSON.parse(frame.split("data: ")[1] ?? "") as LogFrame;
		frames.push(parsed);
	}
	return frames;
};

describe("GET /logs/stream", () => {
	test("replays runtime events whose payload domain matches the filter, unchanged", async () => {
		await initRuntimeLogger("runtime-test", { silent: true });
		emitEvent(context, {
			type: "customer.updated",
			data: { domain: "customer", action: "updated", outcome: "succeeded" },
		});
		emitEvent(context, {
			type: "payment.failed",
			data: { domain: "payment", action: "charged", outcome: "failed" },
		});
		await flushRuntimeLogs();

		const abort = new AbortController();
		// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with DirectEndpointInput.
		const endpoint = streamLogs(rateLimiters) as DirectEndpoint;
		// SAFETY: passing asResponse: true makes the better-call endpoint resolve to a Response.
		const response = (await endpoint({
			query: { domain: "customer" },
			context,
			request: new Request(
				"https://merchant.example.com/logs/stream?domain=customer",
				{ signal: abort.signal },
			),
			asResponse: true,
		})) as Response;
		abort.abort();

		const [connected, ...replayed] = await logFrames(response);
		expect(connected?.message).toBe("Log stream connected");
		expect(replayed).toHaveLength(1);
		expect(replayed[0]?.event).toMatchObject({
			type: "customer.updated",
			data: { domain: "customer" },
		});
		expect(replayed[0]).not.toHaveProperty("domain");
	});
});
