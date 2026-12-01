import { WebHookStatus, WebHookTrigger } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	listWebhookDeliveries,
	replayFailedWebhookDeliveries,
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
		version: "2026-11-26",
		options: { version: "2026-11-26" },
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
			const listed: unknown[][] = [];
			const queues = {
				webhook: {
					remove: async () => 0,
					add: async (
						_name: string,
						_data: unknown,
						opts: { jobId: string },
					) => {
						jobs.push(opts.jobId);
					},
				},
			};
			const call = replayFailedWebhookDeliveries(rateLimiters)({
				params: { id: endpointId },
				context: {
					...context({
						findWebhookEndpointById: async () =>
							endpoint && ({ id: endpointId, ...endpoint } as never),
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
					}),
					internalQueues: queues,
				} as unknown as PaymentContext,
				asResponse: true,
			} as never) as Promise<Response>;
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
			expect((listed[0]![2] as { status: string }).status).toBe(
				WebHookStatus.FAILED,
			);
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
