import { UsageAggregation } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	createMeter,
	createMeterEvent,
	getMeterUsage,
	listMeterEvents,
	listMeters,
	updateMeter,
} from "@/core/api/routes/meters/index";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { type Fake, partialFake } from "@/test-support/partial-fake";

const pass = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: pass,
	create: pass,
	update: pass,
});
const meterId = "mtr_01923f3a-7c2e-7000-8000-000000000001";
const meter = { id: meterId, object: "meter" as const };
const context = (methods: Fake<PaymentContext["internalAdapter"]>) =>
	partialFake<PaymentContext>({
		options: { version: "2026-11-26" },
		version: "2026-11-26",
		baseURL: "https://example.test",
		internalAdapter: methods,
		adapter: { findMany: async () => [] },
		internalQueues: { subscription: { add: async () => ({}) } },
		runtimeEvents: { emit: () => ({}) },
	});

describe("meter routes", () => {
	test("creates, lists, and updates meters", async () => {
		let created: unknown;
		let listed: unknown[] = [];
		let updated:
			| Parameters<PaymentContext["internalAdapter"]["updateMeter"]>
			| undefined;
		const ctx = context({
			createMeter: async (input) => {
				created = input;
				return meter;
			},
			listMeters: async (...args) => {
				listed = args;
				return {
					object: "list" as const,
					data: [],
					has_more: false,
					url: "/meters",
				};
			},
			findMeterById: async () => meter,
			updateMeter: async (id, input) => {
				updated = [id, input];
				return meter;
			},
		});
		await createMeter(rateLimiters)({
			body: {
				name: "API calls",
				slug: "api_calls",
				event_name: "api.call",
				aggregation: UsageAggregation.COUNT,
				active: true,
			},
			context: ctx,
			asResponse: true,
		});
		expect(created).toMatchObject({ slug: "api_calls", aggregation: "COUNT" });
		await listMeters(rateLimiters)({
			query: { limit: 2, starting_after: meterId, active: false },
			context: ctx,
			asResponse: true,
		});
		expect(listed).toEqual([
			2,
			meterId,
			undefined,
			{ active: false, event_name: undefined },
		]);
		await updateMeter(rateLimiters)({
			params: { id: meterId },
			body: { active: false },
			context: ctx,
			asResponse: true,
		});
		expect(updated).toEqual([meterId, { active: false }]);
	});
	test("forwards idempotent event input and date filters", async () => {
		let eventInput: unknown;
		let filters: unknown;
		const ctx = context({
			createUsageEvent: async (input) => {
				eventInput = input;
				return {
					properties: input.properties,
					timestamp: Math.floor(input.timestamp.getTime() / 1000),
				};
			},
			listUsageEvents: async (...args) => {
				filters = args;
				return {
					object: "list" as const,
					data: [],
					has_more: false,
					url: "/meter_events",
				};
			},
		});
		const timestamp = new Date(Date.now() - 60_000);
		await createMeterEvent(rateLimiters)({
			body: {
				external_customer_id: "cust",
				event_name: "api.call",
				properties: {},
				idempotency_key: "idem",
				timestamp,
			},
			context: ctx,
			asResponse: true,
		});
		expect(eventInput).toMatchObject({ idempotency_key: "idem", timestamp });
		const from = new Date("2026-01-01T00:00:00Z");
		const to = new Date("2026-01-31T00:00:00Z");
		await listMeterEvents(rateLimiters)({
			query: {
				limit: 5,
				external_customer_id: "cust",
				timestamp_gte: from,
				timestamp_lte: to,
			},
			context: ctx,
			asResponse: true,
		});
		expect(filters).toEqual([
			5,
			undefined,
			undefined,
			{
				customer_id: undefined,
				external_customer_id: "cust",
				event_name: undefined,
				timestamp_gte: from,
				timestamp_lte: to,
			},
		]);
	});
	test("forwards a query-string usage period as Date values", async () => {
		let args: unknown[] = [];
		const ctx = context({
			findMeterById: async () => meter,
			getMeterUsage: async (...input) => {
				args = input;
				return {};
			},
		});
		const start = new Date("2026-01-01T00:00:00Z");
		const end = new Date("2026-02-01T00:00:00Z");
		// SAFETY: simulates raw ISO query-string parameters before Zod date coercion.
		const rawQuery = {
			customer_id: "cus_01923f3a-7c2e-7000-8000-000000000001",
			period_start: "2026-01-01T00:00:00Z",
			period_end: "2026-02-01T00:00:00Z",
		} as never;
		await getMeterUsage(rateLimiters)({
			params: { id: meterId },
			query: rawQuery,
			context: ctx,
			asResponse: true,
		});
		expect(args).toEqual([
			meterId,
			"cus_01923f3a-7c2e-7000-8000-000000000001",
			start,
			end,
		]);
	});
});
