import { WebHookStatus, WebHookTrigger } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import type { RateLimitResult } from "@/core/api/middlewares/rate-limit";
import {
	listWebhookDeliveries,
	replayFailedWebhookDeliveries,
	replayWebhookDelivery,
	retrieveWebhookDelivery,
} from "@/core/api/routes/webhook-deliveries/index";
import type { PaymentContext } from "@/core/types/context";
import type { WebhookJobData } from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import type {
	DirectEndpoint,
	DirectEndpointInput,
} from "@/test-support/direct-endpoint";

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

// SAFETY: DirectEndpoint invokes better-call routes directly with a partial test context.
const retrieveEndpoint = retrieveWebhookDelivery(
	rateLimiters,
) as DirectEndpoint;
// SAFETY: DirectEndpoint invokes better-call routes directly with a partial test context.
const listEndpoint = listWebhookDeliveries(rateLimiters) as DirectEndpoint;
// SAFETY: DirectEndpoint invokes better-call routes directly with a partial test context.
const replayEndpoint = replayWebhookDelivery(rateLimiters) as DirectEndpoint;
// SAFETY: DirectEndpoint invokes better-call routes directly with a partial test context.
const replayFailedEndpoint = replayFailedWebhookDeliveries(
	rateLimiters,
) as DirectEndpoint;

const callAsResponse = async (
	endpoint: DirectEndpoint,
	input: DirectEndpointInput,
): Promise<Response> => {
	// SAFETY: callers pass asResponse: true so better-call returns a Response.
	return (await endpoint({ ...input, asResponse: true })) as Response;
};

type ListDeliveriesArgs = Parameters<
	PaymentContext["internalAdapter"]["listWebhookDeliveries"]
>;

type TestWebhookQueues = {
	webhook: {
		remove: () => Promise<number>;
		add: (
			name: string,
			data: WebhookJobData,
			opts: { jobId: string },
		) => Promise<void>;
	};
};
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
const context = (
	adapter: Partial<PaymentContext["internalAdapter"]>,
	internalQueues?: TestWebhookQueues,
): PaymentContext => {
	// SAFETY: webhook delivery routes only read version, options.version, internalAdapter, and internalQueues.
	return {
		version: "2026-11-26",
		options: { version: "2026-11-26" },
		internalAdapter: adapter,
		internalQueues,
	} as never;
};

describe("webhook delivery routes", () => {
	test("retrieves and maps public ID", async () => {
		let received = "";
		const response = await callAsResponse(retrieveEndpoint, {
			params: { id },
			context: context({
				findWebhookDeliveryById: async (value) => {
					received = value;
					return delivery;
				},
			}),
		});
		expect(response.status).toBe(200);
		expect(received).not.toBe(id);
		expect(await response.json()).toEqual(delivery);
	});
	test("lists filters and forwards cursors", async () => {
		let args: ListDeliveriesArgs | undefined;
		const response = await callAsResponse(listEndpoint, {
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
		});
		expect(response.status).toBe(200);
		expect(args?.[0]).toBe(2);
		expect(args?.[1]).not.toBe(id);
		expect(args?.[3]?.endpoint_id).not.toBe(delivery.endpoint_id);
	});
	test("replays by delivery ID and maps not found", async () => {
		let received = "";
		await expect(
			callAsResponse(retrieveEndpoint, {
				params: { id },
				context: context({ findWebhookDeliveryById: async () => null }),
			}),
		).rejects.toThrow("not found");
		const response = await callAsResponse(replayEndpoint, {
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
		});
		expect(response.status).toBe(200);
		expect(received).not.toBe(id);
		await expect(
			callAsResponse(retrieveEndpoint, {
				params: { id },
				context: context({ findWebhookDeliveryById: async () => null }),
			}),
		).rejects.toThrow("not found");
	});

	describe("replay of every failed delivery of an endpoint", () => {
		const endpointId = "we_01923f3a-7c2e-7000-8000-000000000002";
		const failed = (count: number, redactedAt: number | null = null) =>
			Array.from({ length: count }, (_, index) => ({
				...delivery,
				id: `whd_${String(index).padStart(8, "0")}-7c2e-7000-8000-000000000001`,
				status: WebHookStatus.FAILED,
				payload_redacted_at: index === 0 ? redactedAt : null,
			}));
		const run = async (
			rows: ReturnType<typeof failed>,
			endpoint: { is_active: boolean } | null,
		) => {
			const retried: string[] = [];
			const jobs: string[] = [];
			const listed: Array<
				[ListDeliveriesArgs[0], ListDeliveriesArgs[1], ListDeliveriesArgs[3]]
			> = [];
			const queues: TestWebhookQueues = {
				webhook: {
					remove: async () => 0,
					add: async (
						_name: string,
						_data: WebhookJobData,
						opts: { jobId: string },
					) => {
						jobs.push(opts.jobId);
					},
				},
			};
			const call = callAsResponse(replayFailedEndpoint, {
				params: { id: endpointId },
				context: context(
					{
						findWebhookEndpointById: async () => {
							if (!endpoint) return null;
							// SAFETY: replay reads only id and is_active from the endpoint row.
							return { id: endpointId, ...endpoint } as never;
						},
						listWebhookDeliveries: async (
							limit,
							startingAfter,
							_before,
							where,
						) => {
							listed.push([limit, startingAfter, where]);
							const from = startingAfter
								? rows.findIndex((row) => row.id === `whd_${startingAfter}`) + 1
								: 0;
							const data = rows.slice(from, from + (limit ?? 10));
							return {
								object: "list",
								data,
								has_more: from + data.length < rows.length,
							};
						},
						retryWebhookDeliveries: async (values) => {
							retried.push(...values);
							return values.map((value) => ({
								...delivery,
								id: `whd_${value}`,
							}));
						},
					},
					queues,
				),
			});
			return { call, retried, jobs, listed };
		};

		test("queues 250 failed deliveries across pages and returns the count", async () => {
			const { call, retried, jobs, listed } = await run(failed(250), {
				is_active: true,
			});
			const response = await call;
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({
				object: "webhook_delivery_replay",
				endpoint_id: endpointId,
				queued: 250,
			});
			expect(retried).toHaveLength(250);
			expect(jobs).toHaveLength(250);
			expect(listed.length).toBeGreaterThan(1);
			expect(listed[0]![0]).toBe(100);
			expect(listed[0]![2]?.status).toBe(WebHookStatus.FAILED);
		});

		test("leaves out a delivery whose payload was removed", async () => {
			const { call, retried } = await run(failed(3, 1), { is_active: true });
			const response = await call;
			expect((await response.json()).queued).toBe(2);
			expect(retried).toHaveLength(2);
		});

		test("refuses a disabled endpoint and queues nothing", async () => {
			const { call, retried, jobs } = await run(failed(5), {
				is_active: false,
			});
			await expect(call).rejects.toMatchObject({
				cause: { errorCode: "WEBHOOK_ENDPOINT_DISABLED", statusCode: 409 },
			});
			expect(retried).toEqual([]);
			expect(jobs).toEqual([]);
		});

		test("maps a missing endpoint to WEBHOOK_ENDPOINT_NOT_FOUND", async () => {
			const { call } = await run(failed(1), null);
			await expect(call).rejects.toMatchObject({
				cause: { errorCode: "WEBHOOK_ENDPOINT_NOT_FOUND", statusCode: 404 },
			});
		});
	});
});
