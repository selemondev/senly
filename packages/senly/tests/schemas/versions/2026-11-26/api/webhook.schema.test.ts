import { describe, expect, test } from "vitest";

import {
	webhookDeliveryResponseSchema,
	webhookEndpointCreateRequestSchema,
	webhookEndpointResponseSchema,
} from "@/core/schemas/versions/2026-11-26/api/index";

const UUID = "019f00c2-6b38-7e26-a5fa-d37dee993ab5";

const baseEndpoint = {
	object: "webhook_endpoint" as const,
	url: "https://example.com/hooks",
	description: null,
	enabled_events: ["payment_intent.succeeded"],
	is_active: true,
	event_shape: "snapshot",
	api_version: "2026-11-26",
	shared_secret: true,
	previous_secret_expires_at: null,
	disabled_reason: null,
	disabled_at: null,
	failing_since: null,
	throttled_until: null,
	deleted: false,
	deleted_at: null,
	created_at: 1_700_000_000,
	updated_at: null,
};

const baseDelivery = {
	object: "webhook_delivery" as const,
	endpoint_id: `we_${UUID}`,
	event_id: `evt_${UUID}`,
	url: "https://example.com/hooks",
	payload: { type: "payment_intent.succeeded" },
	headers: null,
	status_code: null,
	response_body: null,
	payload_redacted_at: null,
	response_time_ms: null,
	error: null,
	status: "PENDING",
	attempts: 0,
	next_retry_at: null,
	delivered_at: null,
	trigger: "SYSTEM",
	created_at: 1_700_000_000,
	updated_at: null,
};

describe("webhook id prefixes (schema validation)", () => {
	test("webhook endpoint id requires the we_ prefix", () => {
		expect(
			webhookEndpointResponseSchema.safeParse({
				...baseEndpoint,
				id: `we_${UUID}`,
				metadata: {},
			}).success,
		).toBe(true);

		expect(
			webhookEndpointResponseSchema.safeParse({
				...baseEndpoint,
				id: UUID,
				metadata: {},
			}).success,
		).toBe(false);
	});

	test("webhook delivery id requires the whd_ prefix (old wd_ rejected)", () => {
		expect(
			webhookDeliveryResponseSchema.safeParse({
				...baseDelivery,
				id: `whd_${UUID}`,
			}).success,
		).toBe(true);

		expect(
			webhookDeliveryResponseSchema.safeParse({
				...baseDelivery,
				id: `wd_${UUID}`,
			}).success,
		).toBe(false);
	});
});

describe("webhook endpoint metadata is true JSON", () => {
	test("accepts nested objects, arrays, booleans, numbers, and null", () => {
		const result = webhookEndpointCreateRequestSchema.safeParse({
			url: "https://example.com/hooks",
			enabled_events: ["payment_intent.succeeded"],
			api_version: "2026-11-26",
			metadata: {
				tags: ["beta"],
				source: "website",
				preferences: { language: "en", marketing: true },
				priority: 5,
				deleted_reason: null,
			},
		});

		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data.metadata?.tags).toEqual(["beta"]);
			expect(result.data.metadata?.priority).toBe(5);
			expect(result.data.metadata?.deleted_reason).toBeNull();
		}
	});

	test("response schema preserves JSON metadata types", () => {
		const result = webhookEndpointResponseSchema.safeParse({
			...baseEndpoint,
			id: `we_${UUID}`,
			metadata: { priority: 5, flags: { vip: true } },
		});

		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data.metadata.priority).toBe(5);
			expect(result.data.metadata.flags).toEqual({ vip: true });
		}
	});
});

describe("webhook endpoint request rules", () => {
	const create = (fields: Record<string, string | string[] | boolean | null>) =>
		webhookEndpointCreateRequestSchema.safeParse({
			url: "https://hooks.example.com/senly",
			enabled_events: ["payment_intent.succeeded"],
			api_version: "2026-11-26",
			...fields,
		});

	test("leaves event names to the plugin-aware route check", () => {
		expect(
			create({ enabled_events: ["better_auth.customer_linked"] }).success,
		).toBe(true);
		expect(
			webhookEndpointResponseSchema.safeParse({
				...baseEndpoint,
				id: `we_${UUID}`,
				enabled_events: ["better_auth.customer_linked"],
			}).success,
		).toBe(true);
	});

	test("rejects an empty event name", () => {
		expect(create({ enabled_events: [""] }).error?.issues).toEqual([
			expect.objectContaining({ path: ["enabled_events", 0] }),
		]);
	});

	test("rejects a private destination with one issue on url", () => {
		const result = create({ url: "https://127.0.0.1/x" });

		expect(result.error?.issues).toEqual([
			expect.objectContaining({
				path: ["url"],
				message:
					"URL host 127.0.0.1 is a private or reserved IP address. Use a public HTTPS host.",
			}),
		]);
	});

	test("rejects a plain HTTP destination with one issue on url", () => {
		const result = create({ url: "http://hooks.example.com/senly" });

		expect(result.error?.issues).toEqual([
			expect.objectContaining({
				path: ["url"],
				message: "URL must use HTTPS.",
			}),
		]);
	});
});
