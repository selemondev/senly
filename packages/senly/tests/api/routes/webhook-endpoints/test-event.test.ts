import { WebHookStatus, WebHookTrigger } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { sendWebhookEndpointTest } from "@/core/api/routes/webhooks/index";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";

const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({ update: passthrough });
// SAFETY: better-call endpoints accept direct-call input objects in unit tests.
const sendTest = sendWebhookEndpointTest(rateLimiters) as DirectEndpoint;
const id = "we_01923f3a-7c2e-7000-8000-000000000002";
const delivery = {
	id: "whd_01923f3a-7c2e-7000-8000-000000000001",
	object: "webhook_delivery" as const,
	endpoint_id: id,
	event_id: "evt_01923f3a-7c2e-7000-8000-000000000003",
	url: "https://example.com",
	payload: { type: "webhook_endpoint.test" },
	headers: null,
	status_code: null,
	response_body: null,
	response_time_ms: null,
	error: null,
	status: WebHookStatus.PENDING,
	attempts: 0,
	next_retry_at: null,
	delivered_at: null,
	trigger: WebHookTrigger.MANUAL,
	created_at: 1,
	updated_at: null,
	payload_redacted_at: null,
};
const context = (
	endpoint: { is_active: boolean } | null,
	created: unknown[] = [],
) =>
	partialFake<PaymentContext & { requestId: string }>({
		version: "2026-11-26",
		requestId: "req_1",
		options: { version: "2026-11-26" },
		internalAdapter: {
			findWebhookEndpointById: async () =>
				endpoint ? { id, ...endpoint } : null,
			createWebhookTestDelivery: async (...args) => {
				created.push(args);
				return delivery;
			},
		},
	});

describe("send a webhook endpoint test event", () => {
	test("returns the MANUAL delivery of the test event", async () => {
		const created: unknown[] = [];
		const response = await sendTest({
			params: { id },
			context: context({ is_active: true }, created),
			asResponse: true,
		});
		expect(response).toBeInstanceOf(Response);
		if (!(response instanceof Response)) throw new Error("expected Response");
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual(delivery);
		expect(created).toHaveLength(1);
	});

	test("refuses a disabled endpoint with WEBHOOK_ENDPOINT_DISABLED", async () => {
		const created: unknown[] = [];
		await expect(
			sendTest({
				params: { id },
				context: context({ is_active: false }, created),
				asResponse: true,
			}),
		).rejects.toMatchObject({
			cause: { errorCode: "WEBHOOK_ENDPOINT_DISABLED", statusCode: 409 },
		});
		expect(created).toEqual([]);
	});

	test("maps a missing endpoint to WEBHOOK_ENDPOINT_NOT_FOUND", async () => {
		await expect(
			sendTest({
				params: { id },
				context: context(null),
				asResponse: true,
			}),
		).rejects.toMatchObject({
			cause: { errorCode: "WEBHOOK_ENDPOINT_NOT_FOUND", statusCode: 404 },
		});
	});
});
