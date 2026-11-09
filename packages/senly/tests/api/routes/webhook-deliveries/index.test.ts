import { WebHookStatus, WebHookTrigger } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	listWebhookDeliveries,
	replayWebhookDelivery,
	retrieveWebhookDelivery,
} from "@/core/api/routes/webhook-deliveries/index";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";

const passthrough = createPaymentMiddleware(async () => ({}));

const rateLimiters = {
	read: passthrough,
	update: passthrough,
} as unknown as RateLimiters;
const id = "whd_01923f3a-7c2e-7000-8000-000000000001";
const delivery = {
	id,
	object: "webhook_delivery" as const,
	endpoint_id: "we_01923f3a-7c2e-7000-8000-000000000002",
	event_id: "evt_01923f3a-7c2e-7000-8000-000000000003",
	url: "https://example.com",
	payload: {},
	headers: null,
	status_code: null,
	response_body: null,
	response_time_ms: null,
	error: null,
	status: WebHookStatus.PENDING,
	attempts: 0,
	next_retry_at: null,
	delivered_at: null,
	trigger: WebHookTrigger.SYSTEM,
	created_at: 1,
	updated_at: null,
	payload_redacted_at: null,
};
const context = (adapter: Partial<PaymentContext["internalAdapter"]>) =>
	({
		version: "2026-08-27",
		options: { version: "2026-08-27" },
		internalAdapter: adapter,
	}) as unknown as PaymentContext;

describe("webhook delivery routes", () => {
	test("retrieves and maps public ID", async () => {
		let received = "";
		const response = (await retrieveWebhookDelivery(rateLimiters)({
			params: { id },
			context: context({
				findWebhookDeliveryById: async (value) => {
					received = value;
					return delivery;
				},
			}),
			asResponse: true,
		} as never)) as Response;
		expect(response.status).toBe(200);
		expect(received).not.toBe(id);
		expect(await response.json()).toEqual(delivery);
	});
	test("lists filters and forwards cursors", async () => {
		let args: unknown[] = [];
		const response = (await listWebhookDeliveries(rateLimiters)({
			query: {
				limit: 2,
				starting_after: id,
				endpoint_id: delivery.endpoint_id,
			},
			context: context({
				listWebhookDeliveries: async (...values) => {
					args = values;
					return {
						object: "list",
						data: [],
						has_more: false,
					};
				},
			}),
			asResponse: true,
		} as never)) as Response;
		expect(response.status).toBe(200);
		expect(args[0]).toBe(2);
		expect(args[1]).not.toBe(id);
		expect((args[3] as Record<string, string>).endpoint_id).not.toBe(
			delivery.endpoint_id,
		);
	});
	test("replays by delivery ID and maps not found", async () => {
		let received = "";
		await expect(
			retrieveWebhookDelivery(rateLimiters)({
				params: { id },
				context: context({ findWebhookDeliveryById: async () => null }),
				asResponse: true,
			} as never),
		).rejects.toThrow("not found");
		const response = (await replayWebhookDelivery(rateLimiters)({
			params: { id },
			context: context({
				findWebhookDeliveryById: async () => delivery,
				// SAFETY: replay reads only is_active from the endpoint row.
				findWebhookEndpointById: async () =>
					({ id: delivery.endpoint_id, is_active: true }) as never,
				retryWebhookDelivery: async (value) => {
					received = value;
					return delivery;
				},
			}),
			asResponse: true,
		} as never)) as Response;
		expect(response.status).toBe(200);
		expect(received).not.toBe(id);
		await expect(
			retrieveWebhookDelivery(rateLimiters)({
				params: { id },
				context: context({ findWebhookDeliveryById: async () => null }),
				asResponse: true,
			} as never),
		).rejects.toThrow("not found");
	});
});
