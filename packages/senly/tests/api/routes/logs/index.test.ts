import { flushRuntimeLogs, initRuntimeLogger } from "@senly/logger";
import { describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { streamLogs } from "@/core/api/routes/logs/index";
import { emitEvent } from "@/core/api/utils/emit-events";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";

const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = { read: passthrough } as unknown as RateLimiters;

const context = {
	appName: "Billing",
	baseURL: "",
	tunnelURL: "",
	version: "2026-08-27",
	options: { version: "2026-08-27" },
	runtimeEvents: { emit: (event: unknown) => event },
} as unknown as PaymentContext;

/** Every `log` frame's data, read until the aborted stream closes. */
const logFrames = async (
	response: Response,
): Promise<Array<Record<string, unknown>>> => {
	const text = await response.text();
	return text
		.split("\n\n")
		.filter((frame) => frame.includes("event: log\n"))
		.map(
			(frame) =>
				JSON.parse(frame.split("data: ")[1] ?? "") as Record<string, unknown>,
		);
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
		const response = (await streamLogs(rateLimiters)({
			query: { domain: "customer" },
			context,
			request: new Request(
				"https://merchant.example.com/logs/stream?domain=customer",
				{ signal: abort.signal },
			),
			asResponse: true,
		} as never)) as Response;
		// Replay is enqueued on connect; closing the stream lets the body end.
		abort.abort();

		const [connected, ...replayed] = await logFrames(response);
		expect(connected?.message).toBe("Log stream connected");
		expect(replayed).toHaveLength(1);
		expect(replayed[0]?.event).toMatchObject({
			type: "customer.updated",
			data: { domain: "customer" },
		});
		// The record is sent as logged: the facets stay nested.
		expect(replayed[0]).not.toHaveProperty("domain");
	});
});
