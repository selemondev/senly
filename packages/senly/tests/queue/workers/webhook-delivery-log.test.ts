import { flushRuntimeLogs, initRuntimeLogger } from "@senly/logger";
import { subscribeToLogs } from "@senly/logger/stream";
import { describe, expect, it } from "vitest";
import * as z from "zod";

import {
	isWebhookDeliveryFailureLogged,
	logWebhookDeliveryFailure,
} from "@/core/queue/workers/webhook-delivery-log";

const deliveryLogEventSchema = z.looseObject({
	level: z.string(),
	action: z.string(),
	outcome: z.string().optional(),
	event: z.looseObject({ type: z.string() }).optional(),
	details: z.looseObject({ reason: z.string().optional() }).optional(),
	requestLogs: z.array(z.looseObject({ message: z.string() })).optional(),
	error: z.looseObject({ message: z.string() }).optional(),
});

type DeliveryLogEvent = z.output<typeof deliveryLogEventSchema>;

const capture = async (run: () => void): Promise<DeliveryLogEvent[]> => {
	await initRuntimeLogger("webhook-log-test", { silent: true });
	const events: DeliveryLogEvent[] = [];
	const unsubscribe = subscribeToLogs((event) => {
		const parsed = deliveryLogEventSchema.safeParse(event);
		if (parsed.success && parsed.data.action.startsWith("webhook.delivery")) {
			events.push(parsed.data);
		}
	});
	try {
		run();
		await flushRuntimeLogs();
	} finally {
		unsubscribe();
	}
	return events;
};

const failure = {
	endpointId: "we_019f00c2-6b38-7e26-a5fa-d37dee993ab5",
	deliveryId: "whd_019f00c2-6b38-7e26-a5fa-d37dee993ab6",
	eventType: "payment_intent.succeeded",
	maxAttempts: 5,
};

describe("logWebhookDeliveryFailure", () => {
	it("warns once for an attempt that will be retried", async () => {
		const events = await capture(() =>
			logWebhookDeliveryFailure({
				...failure,
				attempt: 2,
				statusCode: 503,
				error: new Error("HTTP 503: upstream unavailable"),
				final: false,
			}),
		);

		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({
			level: "warn",
			action: "webhook.delivery_attempt_failed",
			outcome: "retried",
			event: { type: "payment_intent.succeeded" },
			details: {
				endpointId: failure.endpointId,
				deliveryId: failure.deliveryId,
				attempt: 2,
				maxAttempts: 5,
				statusCode: 503,
				reason: "HTTP 503: upstream unavailable",
			},
		});
		expect(events[0]?.requestLogs?.[0]?.message).toBe(
			`Webhook delivery ${failure.deliveryId} to ${failure.endpointId} failed on attempt 2 of 5: HTTP 503: upstream unavailable. Senly retries it.`,
		);
	});

	it("logs one error when the delivery stops for good", async () => {
		const events = await capture(() =>
			logWebhookDeliveryFailure({
				...failure,
				attempt: 1,
				statusCode: null,
				error: new Error(
					"Webhook destination resolved to a blocked private IPv4 address: 10.0.0.5",
				),
				final: true,
			}),
		);

		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({
			level: "error",
			action: "webhook.delivery_failed",
			outcome: "failed",
			details: { attempt: 1, statusCode: null },
		});
		expect(events[0]?.error?.message).toBe(
			`Webhook delivery ${failure.deliveryId} to ${failure.endpointId} failed after attempt 1 of 5: Webhook destination resolved to a blocked private IPv4 address: 10.0.0.5. Senly stops retrying it.`,
		);
	});

	it("caps the reason at 200 characters", async () => {
		const events = await capture(() =>
			logWebhookDeliveryFailure({
				...failure,
				attempt: 5,
				statusCode: 500,
				error: new Error(`HTTP 500: ${"x".repeat(600)}`),
				final: true,
			}),
		);

		expect(events[0]?.details?.reason).toHaveLength(200);
	});

	it("marks the logged error so the generic worker failure log can skip it", async () => {
		const logged = new Error("HTTP 502: bad gateway");
		await capture(() =>
			logWebhookDeliveryFailure({
				...failure,
				attempt: 1,
				statusCode: 502,
				error: logged,
				final: false,
			}),
		);

		expect(isWebhookDeliveryFailureLogged(logged)).toBe(true);
		expect(isWebhookDeliveryFailureLogged(new Error("signing failed"))).toBe(
			false,
		);
		expect(isWebhookDeliveryFailureLogged("not an error")).toBe(false);
	});
});
