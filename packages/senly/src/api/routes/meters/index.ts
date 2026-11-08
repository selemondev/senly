import { ApiError } from "@senly/errors";

import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { openapi } from "@/core/api/utils/openapi";
import {
	errorSchema,
	internalErrorResponse,
	originForbiddenResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
	unsupportedMediaTypeResponse,
} from "@/core/api/utils/openapi-responses";
import { now, runWithClock } from "@/core/context/clock";
import type {
	MeterCreate,
	MeterList,
	MeterUpdate,
	MeterUsageQuery,
	UsageEventCreateRequest,
	UsageEventList,
} from "@/core/schemas";
import {
	meterCreateSchema,
	meterListSchema,
	meterRetrieveSchema,
	meterUpdateSchema,
	meterUsageQuerySchema,
	usageEventCreateSchema,
	usageEventListSchema,
	usageEventRetrieveSchema,
} from "@/core/schemas";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";
import { resolveCustomerClock } from "../customer-clock";

const METER_EVENT_MAX_FUTURE_MS = 5 * 60 * 1000;
const METER_EVENT_MAX_AGE_MS = 35 * 24 * 60 * 60 * 1000;

const use = (rateLimiter: RateLimiters, limiter: keyof RateLimiters) => [
	versionMiddleware,
	requestIdMiddleware,
	rateLimiter[limiter],
];
const notFound = (message: string, code: string): never => {
	throw new ApiError(message, code, 404);
};
const responses = (description: string, status = "200") => ({
	[status]: { description, headers: { ...commonHeaders } },
});

export const createMeter = (r: RateLimiters) =>
	createPaymentEndpoint(
		"/meters",
		{
			method: "POST",
			operationId: "createMeter",
			use: use(r, "create"),
			body: meterCreateSchema,
			metadata: {
				$Infer: { body: {} as MeterCreate },
				openapi: openapi({
					summary: "Create a meter",
					tags: ["Meters"],
					description: "Create a usage meter.",
					responses: {
						...responses("Meter created", "201"),
						"400": {
							description: "Invalid request body",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR", "INVALID_JSON"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"409": {
							description: "A meter with this slug already exists",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"METER_ALREADY_EXISTS",
									]),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) =>
			ctx.json(await ctx.context.internalAdapter.createMeter(ctx.body), {
				status: 201,
			}),
	);
export const retrieveMeter = (r: RateLimiters) =>
	createPaymentEndpoint(
		"/meters/:id",
		{
			method: "GET",
			operationId: "retrieveMeter",
			use: use(r, "read"),
			params: meterRetrieveSchema,
			metadata: {
				openapi: openapi({
					summary: "Retrieve a meter",
					tags: ["Meters"],
					description: "Retrieve a usage meter.",
					responses: {
						...responses("Meter retrieved"),
						"400": {
							description: "Invalid path parameter",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Meter not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"METER_NOT_FOUND",
									]),
								},
							},
						},
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const result = await ctx.context.internalAdapter.findMeterById(
				ctx.params.id,
			);
			if (!result)
				notFound(`Meter ${ctx.params.id} not found`, "METER_NOT_FOUND");
			return ctx.json(result);
		},
	);
export const updateMeter = (r: RateLimiters) =>
	createPaymentEndpoint(
		"/meters/:id",
		{
			method: "PUT",
			operationId: "updateMeter",
			use: use(r, "update"),
			params: meterRetrieveSchema,
			body: meterUpdateSchema,
			metadata: {
				$Infer: { body: {} as MeterUpdate },
				openapi: openapi({
					summary: "Update a meter",
					tags: ["Meters"],
					description:
						"Update a usage meter. Once a price uses the meter, event_name, filter, " +
						"aggregation and aggregation_property cannot change (409 METER_IN_USE). A meter that a " +
						"subscription which has not ended bills cannot be deactivated (409 METER_IN_USE).",
					responses: {
						...responses("Meter updated"),
						"400": {
							description: "Invalid path parameter or request body",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR", "INVALID_JSON"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Meter not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"METER_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description: "Conflicts with the current state",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"METER_IN_USE",
									]),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const existing = await ctx.context.internalAdapter.findMeterById(
				ctx.params.id,
			);
			if (!existing)
				notFound(`Meter ${ctx.params.id} not found`, "METER_NOT_FOUND");
			return ctx.json(
				await ctx.context.internalAdapter.updateMeter(ctx.params.id, ctx.body),
			);
		},
	);
export const listMeters = (r: RateLimiters) =>
	createPaymentEndpoint(
		"/meters",
		{
			method: "GET",
			operationId: "listMeters",
			use: use(r, "read"),
			query: meterListSchema,
			metadata: {
				$Infer: { query: {} as MeterList },
				openapi: openapi({
					summary: "List meters",
					tags: ["Meters"],
					description: "List usage meters.",
					responses: {
						...responses("Meters listed"),
						"400": {
							description: "Invalid query parameter",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR", "INVALID_CURSOR"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { limit, starting_after, ending_before, active, event_name } =
				ctx.query;
			return ctx.json(
				await ctx.context.internalAdapter.listMeters(
					limit,
					starting_after,
					ending_before,
					{ active, event_name },
				),
			);
		},
	);
export const getMeterUsage = (r: RateLimiters) =>
	createPaymentEndpoint(
		"/meters/:id/usage",
		{
			method: "GET",
			operationId: "getMeterUsage",
			use: use(r, "read"),
			params: meterRetrieveSchema,
			query: meterUsageQuerySchema,
			metadata: {
				$Infer: { query: {} as MeterUsageQuery },
				openapi: openapi({
					summary: "Retrieve meter usage",
					tags: ["Meters"],
					description: "Calculate customer usage and available credits.",
					responses: {
						...responses("Meter usage calculated"),
						"400": {
							description: "Invalid path parameter or query parameter",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Meter not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"METER_NOT_FOUND",
									]),
								},
							},
						},
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const meter = await ctx.context.internalAdapter.findMeterById(
				ctx.params.id,
			);
			if (!meter)
				notFound(`Meter ${ctx.params.id} not found`, "METER_NOT_FOUND");
			const { customer_id, period_start, period_end } = ctx.query;
			return ctx.json(
				await ctx.context.internalAdapter.getMeterUsage(
					ctx.params.id,
					customer_id,
					period_start,
					period_end,
				),
			);
		},
	);

export const createMeterEvent = (r: RateLimiters) =>
	createPaymentEndpoint(
		"/meter_events",
		{
			method: "POST",
			operationId: "createMeterEvent",
			use: use(r, "create"),
			body: usageEventCreateSchema,
			metadata: {
				$Infer: { body: {} as UsageEventCreateRequest },
				openapi: openapi({
					summary: "Create a meter event",
					tags: ["Meters"],
					description:
						"Record an idempotent meter event. The idempotency key is scoped to the " +
						"customer and event name, so one request id can record several event names. A timestamp more than " +
						"5 minutes after the current time is refused (400 TIMESTAMP_IN_FUTURE), and one more than 35 days before it " +
						"is refused (400 TIMESTAMP_TOO_OLD). An event dated before the open billing period of a " +
						"subscription that bills it is refused (400 TIMESTAMP_IN_INVOICED_PERIOD). A subscription with a metered, " +
						"tiered or volume price keeps its ended period open until metering.finalizationGraceMinutes (60 by default) " +
						"after the period end, when its renewal invoice bills that period's usage.",
					responses: {
						...responses("Meter event recorded", "201"),
						"400": {
							description:
								"Invalid request body, no active meter for the event, an invalid meter property, or a timestamp outside the accepted window",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"INVALID_METER_PROPERTY",
											"NO_ACTIVE_METER",
											"TIMESTAMP_IN_FUTURE",
											"TIMESTAMP_IN_INVOICED_PERIOD",
											"TIMESTAMP_TOO_OLD",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Customer not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"CUSTOMER_NOT_FOUND",
									]),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const {
				data: [customer],
			} = await ctx.context.internalAdapter.listCustomers(
				1,
				undefined,
				undefined,
				{
					external_id: ctx.body.external_customer_id,
				},
			);
			const event = await runWithClock(
				await resolveRowClock(
					ctx.context.internalAdapter,
					customer?.test_clock_id ?? null,
				),
				async () => {
					if (customer) {
						const replay =
							await ctx.context.internalAdapter.findUsageEventByIdempotencyKey(
								customer.id,
								ctx.body.event_name,
								ctx.body.idempotency_key,
							);
						if (replay) return replay;
					}
					const current = now();
					const timestamp = ctx.body.timestamp ?? current;
					const offset = timestamp.getTime() - current.getTime();
					if (offset > METER_EVENT_MAX_FUTURE_MS) {
						throw new ApiError(
							`Event timestamp ${timestamp.toISOString()} is more than 5 minutes after the current time ${current.toISOString()}`,
							"TIMESTAMP_IN_FUTURE",
							400,
							{ param: "timestamp" },
						);
					}
					if (-offset > METER_EVENT_MAX_AGE_MS) {
						throw new ApiError(
							`Event timestamp ${timestamp.toISOString()} is more than 35 days before the current time ${current.toISOString()}`,
							"TIMESTAMP_TOO_OLD",
							400,
							{ param: "timestamp" },
						);
					}
					return ctx.context.internalAdapter.createUsageEvent({
						...ctx.body,
						timestamp,
					});
				},
			);
			return ctx.json(event, { status: 201 });
		},
	);
export const retrieveMeterEvent = (r: RateLimiters) =>
	createPaymentEndpoint(
		"/meter_events/:id",
		{
			method: "GET",
			operationId: "retrieveMeterEvent",
			use: use(r, "read"),
			params: usageEventRetrieveSchema,
			metadata: {
				openapi: openapi({
					summary: "Retrieve a meter event",
					tags: ["Meters"],
					description:
						"Retrieve a meter event. A canceled event carries canceled_at in Unix seconds.",
					responses: {
						...responses("Meter event retrieved"),
						"400": {
							description: "Invalid path parameter",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Meter event not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"METER_EVENT_NOT_FOUND",
									]),
								},
							},
						},
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const result = await ctx.context.internalAdapter.findUsageEventById(
				ctx.params.id,
			);
			if (!result)
				notFound(
					`Meter event ${ctx.params.id} not found`,
					"METER_EVENT_NOT_FOUND",
				);
			return ctx.json(result);
		},
	);
export const cancelMeterEvent = (r: RateLimiters) =>
	createPaymentEndpoint(
		"/meter_events/:id/cancel",
		{
			method: "POST",
			operationId: "cancelMeterEvent",
			use: use(r, "update"),
			params: usageEventRetrieveSchema,
			metadata: {
				openapi: openapi({
					summary: "Cancel a meter event",
					tags: ["Meters"],
					description:
						"Cancel a meter event within 24 hours of recording it, while its billing period is not invoiced. " +
						"A canceled event leaves meter usage, invoices and the meter event list, and keeps canceled_at. " +
						"Canceling a canceled event returns it unchanged. An event recorded more than 24 hours ago is " +
						"refused (409 METER_EVENT_CANCEL_WINDOW_CLOSED), and one dated in an invoiced billing period is " +
						"refused (409 METER_EVENT_PERIOD_INVOICED).",
					responses: {
						...responses("Meter event canceled"),
						"404": {
							description: "Meter event not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"METER_EVENT_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"The event was recorded more than 24 hours ago, or its billing period is invoiced",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"METER_EVENT_CANCEL_WINDOW_CLOSED",
										"METER_EVENT_PERIOD_INVOICED",
									]),
								},
							},
						},
					},
				}),
			},
		},
		async (ctx) => {
			const { internalAdapter } = ctx.context;
			const existing = await internalAdapter.findUsageEventById(ctx.params.id);
			if (!existing)
				notFound(
					`Meter event ${ctx.params.id} not found`,
					"METER_EVENT_NOT_FOUND",
				);
			const clock = existing?.customer_id
				? await resolveCustomerClock(internalAdapter, existing.customer_id)
				: await resolveRowClock(internalAdapter, null);
			const canceled = await runWithClock(clock, () =>
				internalAdapter.cancelUsageEvent(ctx.params.id),
			);
			if (!canceled)
				notFound(
					`Meter event ${ctx.params.id} not found`,
					"METER_EVENT_NOT_FOUND",
				);
			return ctx.json(canceled);
		},
	);
export const listMeterEvents = (r: RateLimiters) =>
	createPaymentEndpoint(
		"/meter_events",
		{
			method: "GET",
			operationId: "listMeterEvents",
			use: use(r, "read"),
			query: usageEventListSchema,
			metadata: {
				$Infer: { query: {} as UsageEventList },
				openapi: openapi({
					summary: "List meter events",
					tags: ["Meters"],
					description: "List meter events that are not canceled.",
					responses: {
						...responses("Meter events listed"),
						"400": {
							description: "Invalid query parameter",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR", "INVALID_CURSOR"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const {
				limit,
				starting_after,
				ending_before,
				customer_id,
				external_customer_id,
				event_name,
				timestamp_gte,
				timestamp_lte,
			} = ctx.query;
			return ctx.json(
				await ctx.context.internalAdapter.listUsageEvents(
					limit,
					starting_after,
					ending_before,
					{
						customer_id,
						external_customer_id,
						event_name,
						timestamp_gte,
						timestamp_lte,
					},
				),
			);
		},
	);
