import { ApiError, IdempotencyKeyReuseError } from "@senly/errors";
import { AuditAction, AuditActor, EventsEnum, Model } from "@senly/shared";

import {
	commonHeaders,
	endingBeforeDescription,
	startingAfterDescription,
} from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { emitEvent } from "@/core/api/utils/emit-events";
import type {
	SenlyApiEventMeta,
	SenlyRequestEventMeta,
} from "@/core/api/utils/event-schema";
import { buildEventData, getErrorMeta } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import type { BetterCallOpenAPISchema } from "@/core/api/utils/openapi";
import { openapi, publicIdOpenApi } from "@/core/api/utils/openapi";
import {
	errorSchema,
	internalErrorResponse,
	originForbiddenResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
	unsupportedMediaTypeResponse,
} from "@/core/api/utils/openapi-responses";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { getDurationMs } from "@/core/api/utils/request-timing";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { realClock, runWithClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import { stableStringify, violatesConstraint } from "@/core/idempotency";
import { USAGE_MAX_FUTURE_MS } from "@/core/metering/usage-time";
import type {
	UsageRecordCreateRequest,
	UsageRecordListRequest,
	UsageRecordResponse,
} from "@/core/schemas";
import {
	usageRecordCreateSchema,
	usageRecordListSchema,
	usageRecordRetrieveSchema,
} from "@/core/schemas";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type {
	PaymentContext,
	UsageAlertEvaluation,
} from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import {
	fireUsageAlerts,
	reportUsageCapRelease,
} from "@/core/usage-alerts/fire";
import { getAuditIpAddress } from "@/core/utils/request-ip";
import { getCurrentUnixTimestamp } from "@/core/utils/time";

import { createPaymentEndpoint } from "../..";

type UsageRecordRouteContext = {
	context: PaymentContext & { requestId?: string };
	request?: Request;
};

const getUsageRecordRequestMeta = (
	ctx: UsageRecordRouteContext,
	route: string,
	startedAt: number,
	statusCode: number,
): SenlyRequestEventMeta => {
	return {
		requestId: ctx.context.requestId ?? null,
		method: ctx.request?.method ?? null,
		route,
		statusCode,
		durationMs: getDurationMs(startedAt),
		userAgent: ctx.request?.headers.get("user-agent") ?? null,
		forwardedFor: ctx.request?.headers.get("x-forwarded-for") ?? null,
		realIp: ctx.request?.headers.get("x-real-ip") ?? null,
	};
};

const getUsageRecordApiEventMeta = (
	event?: {
		id: string;
		type: string;
		object_type?: string | null;
		object_id?: string | null;
		api_version?: string | null;
	} | null,
): SenlyApiEventMeta | null =>
	event
		? {
				id: event.id,
				type: event.type,
				objectType: event.object_type ?? null,
				objectId: event.object_id ?? null,
				apiVersion: event.api_version ?? null,
			}
		: null;

const emitUsageRecordFailure = (
	ctx: UsageRecordRouteContext,
	options: {
		type: string;
		route: string;
		startedAt: number;
		error: unknown;
		usageRecordId?: string | null;
		input?: Record<string, unknown>;
	},
) => {
	const errorMeta = getErrorMeta(options.error);

	emitEvent(ctx.context, {
		type: options.type,
		data: buildEventData({
			domain: "usage_record",
			action: options.type.replace(/^usage_record\./, ""),
			outcome: "failed",
			resource: options.usageRecordId ? { id: options.usageRecordId } : null,
			request: getUsageRecordRequestMeta(
				ctx,
				options.route,
				options.startedAt,
				errorMeta.statusCode,
			),
			details: {
				input: options.input ?? null,
			},
			error: errorMeta,
		}),
	});
};

const isUsageRecordIdempotencyConflict = (cause: unknown): boolean =>
	violatesConstraint(cause, "usage_records_idempotency_key_idx");

const assertSameUsageRecordRequest = (
	stored: UsageRecordResponse,
	request: UsageRecordCreateRequest,
) => {
	if (
		stripPrefix(stored.subscription_item_id) !==
			stripPrefix(request.subscription_item_id) ||
		stored.quantity !== request.quantity ||
		(request.recorded_at !== undefined &&
			stored.recorded_at !== request.recorded_at) ||
		stableStringify(stored.metadata ?? {}) !==
			stableStringify(request.metadata ?? {})
	) {
		throw new IdempotencyKeyReuseError("usage_record.create");
	}
};

const usageRecordResponseOpenApiSchema: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		id: publicIdOpenApi("mbur"),
		object: { type: "string", enum: ["usage_record"] },
		subscription_id: publicIdOpenApi("sub"),
		subscription_item_id: publicIdOpenApi("si"),
		quantity: { type: "integer" },
		recorded_at: {
			type: "integer",
			description: "Unix timestamp",
		},
		idempotency_key: { type: "string", format: "uuid" },
		metadata: {
			type: "object",
			additionalProperties: {
				oneOf: [{ type: "string" }, { type: "number" }],
			},
		},
		created_at: {
			type: "integer",
			description: "Unix timestamp",
		},
		canceled_at: {
			type: "integer",
			nullable: true,
			description: "Unix timestamp",
		},
	},
	required: [
		"id",
		"object",
		"subscription_id",
		"subscription_item_id",
		"quantity",
		"recorded_at",
		"metadata",
		"created_at",
		"canceled_at",
	],
};
export const createUsageRecord = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/usage_records",
		{
			method: "POST",
			operationId: "createUsageRecord",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: usageRecordCreateSchema,
			metadata: {
				$Infer: {
					body: {} as UsageRecordCreateRequest,
				},
				openapi: openapi({
					summary: "Create a usage record",
					tags: ["Usage Records"],
					description:
						"Report usage for a metered subscription item. Usage records are append-only. " +
						"At renewal, the period's records are aggregated with the price's usage_aggregation " +
						"and billed through its tiers as a usage line, separate from the item's licensed quantity. " +
						"A usage record cannot be updated; POST /usage_records/:id/cancel cancels one within 24 hours. " +
						"The subscription item must belong to a price with a usage-based pricing model " +
						"(TIERED or VOLUME with usage_aggregation set). " +
						"Prices of type METERED bill from meter events and refuse usage records. " +
						"Use idempotency_key to safely retry requests without double-counting.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: [
										"subscription_item_id",
										"quantity",
										"idempotency_key",
									],
									properties: {
										subscription_item_id: publicIdOpenApi("si", {
											description: "The subscription item to report usage for",
										}),
										quantity: {
											type: "integer",
											minimum: 0,
											maximum: 2147483647,
											description:
												"The usage quantity to record, from 0 to 2147483647. A quantity of 0 records a reading that fell to zero.",
										},
										recorded_at: {
											type: "integer",
											minimum: 0,
											maximum: 253_402_300_799,
											description:
												"Unix timestamp of when the usage occurred. Defaults to the current time. " +
												"Must be at most 5 minutes after the current time and not before the subscription's open billing period.",
										},
										idempotency_key: {
											type: "string",
											format: "uuid",
											description:
												"Required unique key to prevent duplicate usage records. A repeat with the same " +
												"subscription_item_id, quantity, recorded_at and metadata returns the stored record with 201; " +
												"a repeat with any of them changed returns 422 IDEMPOTENCY_KEY_REUSE.",
										},
										metadata: {
											type: "object",
											additionalProperties: {
												oneOf: [{ type: "string" }, { type: "number" }],
											},
											description:
												"Arbitrary key-value pairs for your own tracking",
										},
									},
								},
							},
						},
					},
					responses: {
						"201": {
							description:
								"Usage record created. A repeat with the same idempotency_key and body returns the stored record with the same status",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: usageRecordResponseOpenApiSchema,
								},
							},
						},
						"400": {
							description:
								"Invalid request body or subscription item does not support usage reporting",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"NOT_USAGE_BASED",
											"RECORDED_AT_IN_FUTURE",
											"RECORDED_AT_IN_INVOICED_PERIOD",
											"USAGE_RECORD_ON_METERED_PRICE",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Subscription item or subscription not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"SUBSCRIPTION_ITEM_NOT_FOUND",
										"SUBSCRIPTION_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"The subscription is not ACTIVE, TRIALING or PAST_DUE (error.context.status names its status), or the usage would pass a usage alert's limit with stop_at_limit and nothing is recorded",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"SUBSCRIPTION_NOT_ACTIVE",
										"USAGE_LIMIT_REACHED",
									]),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"422": {
							description:
								"The idempotency key was already used with a different body",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"IDEMPOTENCY_KEY_REUSE",
									]),
								},
							},
						},
						"429": rateLimitResponse,
						"500": {
							description: "Internal server error",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("api_error", [
										"INTERNAL_ERROR",
										"INTERNAL_SERVER_ERROR",
									]),
								},
							},
						},
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const route = "/usage_records";
			const {
				subscription_item_id,
				quantity,
				recorded_at,
				idempotency_key,
				metadata,
			} = ctx.body;

			try {
				const existingByKey =
					await ctx.context.internalAdapter.findUsageRecordByIdempotencyKey(
						idempotency_key,
					);
				if (existingByKey) {
					assertSameUsageRecordRequest(existingByKey, ctx.body);
					ctx.setStatus(201);
					return ctx.json(existingByKey, { status: 201 });
				}

				const subscriptionItem =
					await ctx.context.internalAdapter.findSubscriptionItemById(
						subscription_item_id,
					);
				if (!subscriptionItem) {
					throw new ApiError(
						`Subscription item ${subscription_item_id} not found`,
						"SUBSCRIPTION_ITEM_NOT_FOUND",
						404,
					);
				}

				const subscription =
					await ctx.context.internalAdapter.findSubscriptionById(
						subscriptionItem.subscription_id,
					);
				if (!subscription) {
					throw new ApiError(
						`Subscription ${subscriptionItem.subscription_id} not found`,
						"SUBSCRIPTION_NOT_FOUND",
						404,
					);
				}
				return await runWithClock(
					await resolveRowClock(
						ctx.context.internalAdapter,
						subscription.test_clock_id,
					),
					async () => {
						if (
							subscription.status !== "ACTIVE" &&
							subscription.status !== "TRIALING" &&
							subscription.status !== "PAST_DUE"
						) {
							throw new ApiError(
								`Cannot report usage for a subscription in ${subscription.status} status. ` +
									`Subscription must be ACTIVE, TRIALING or PAST_DUE.`,
								"SUBSCRIPTION_NOT_ACTIVE",
								409,
								{ status: subscription.status },
							);
						}

						const price = await ctx.context.internalAdapter.findPriceById(
							subscriptionItem.price_id,
							{ includeArchived: true },
						);
						if (price?.type === "METERED") {
							throw new ApiError(
								`Price ${price.id} bills from meter events of meter ${price.meter_id} and refuses usage records`,
								"USAGE_RECORD_ON_METERED_PRICE",
								400,
								{ price_id: price.id, meter_id: price.meter_id },
							);
						}
						if (
							!price ||
							(price.pricing_model !== Model.TIERED &&
								price.pricing_model !== Model.VOLUME) ||
							!price.usage_aggregation
						) {
							throw new ApiError(
								"This subscription item's price does not support usage-based billing. " +
									"Usage records can only be created for prices with TIERED or VOLUME pricing models " +
									"that have usage_aggregation configured.",
								"NOT_USAGE_BASED",
								400,
							);
						}

						if (
							recorded_at !== undefined &&
							recorded_at >
								getCurrentUnixTimestamp() + USAGE_MAX_FUTURE_MS / 1000
						) {
							throw new ApiError(
								"recorded_at is more than 5 minutes after the current time",
								"RECORDED_AT_IN_FUTURE",
								400,
							);
						}

						let measured: UsageAlertEvaluation[] | undefined;
						const { result, event } = await atomicStateChange(
							ctx.context.adapter,
							ctx.context.internalAdapter,
							{
								execute: () => {
									return ctx.context.internalAdapter.createUsageRecord(
										{
											subscription_item_id,
											quantity,
											recorded_at,
											idempotency_key,
											metadata,
										},
										{
											onUsageAlertsMeasured: (evaluations) => {
												measured = evaluations;
											},
										},
									);
								},
								event: (usageRecord) => ({
									type: EventsEnum.USAGE_RECORD_CREATED,
									data: {
										usage_record: usageRecord,
										subscription_item: subscriptionItem,
									},
									object_type: "usage_record",
									object_id: usageRecord.id,
									api_version: ctx.context.version,
									request_id: ctx.context.requestId,
									idempotency_key: generateEventIdempotencyKey(
										EventsEnum.USAGE_RECORD_CREATED,
										usageRecord.id,
									),
								}),
								afterEvent: async ({ result: usageRecord, event }) => {
									await ctx.context.internalAdapter.createAuditLog({
										action: AuditAction.CREATE,
										actor_type: AuditActor.API,
										object_type: "usage_record",
										object_id: usageRecord.id,
										changes: { after: usageRecord },
										api_version: event.api_version,
										ip_address: getAuditIpAddress(
											ctx.request,
											ctx.context.options,
										),
										user_agent:
											ctx.request?.headers.get("user-agent") ?? undefined,
										metadata: { request_id: ctx.context.requestId },
									});
								},
							},
						).catch(async (error: unknown) => {
							if (
								error instanceof ApiError &&
								error.errorCode === "USAGE_LIMIT_REACHED"
							) {
								await fireUsageAlerts(ctx, {
									subscription_item_id: subscriptionItem.id,
								});
							}
							throw error;
						});

						await runPostCommitEffects(ctx, {
							event,
							scope: "usage_record.create",
							task: async () => {
								emitEvent(ctx.context, {
									type: "usage_record.created",
									data: buildEventData({
										domain: "usage_record",
										action: "created",
										resource: result,
										request: getUsageRecordRequestMeta(
											ctx,
											route,
											startedAt,
											201,
										),
										apiEvent: getUsageRecordApiEventMeta(event),
										related: {
											subscriptionId: subscription.id,
											subscriptionItemId: subscription_item_id,
											priceId: price?.id ?? null,
										},
									}),
								});
							},
						});

						if (measured) {
							await fireUsageAlerts(
								ctx,
								{ subscription_item_id: subscriptionItem.id },
								measured,
							);
						}
						ctx.setStatus(201);
						return ctx.json(result, { status: 201 });
					},
				);
			} catch (error) {
				if (isUsageRecordIdempotencyConflict(error)) {
					const existingByKey =
						await ctx.context.internalAdapter.findUsageRecordByIdempotencyKey(
							idempotency_key,
						);

					if (existingByKey) {
						assertSameUsageRecordRequest(existingByKey, ctx.body);
						ctx.setStatus(201);
						return ctx.json(existingByKey, { status: 201 });
					}

					throw new ApiError(
						"Usage record idempotency conflict occurred, but the existing record could not be reloaded.",
						"INTERNAL_ERROR",
						500,
					);
				}

				emitUsageRecordFailure(ctx, {
					type: "usage_record.create_failed",
					route,
					startedAt,
					error,
					input: {
						subscription_item_id,
						quantity,
						recorded_at: recorded_at ?? null,
						idempotency_key,
						metadata: metadata ?? null,
					},
				});
				throw error;
			}
		},
	);
export const retrieveUsageRecord = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/usage_records/:id",
		{
			method: "GET",
			operationId: "retrieveUsageRecord",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: usageRecordRetrieveSchema,
			metadata: {
				openapi: openapi({
					summary: "Retrieve a usage record",
					tags: ["Usage Records"],
					description:
						"Retrieve a usage record by its ID. A canceled record carries canceled_at in Unix seconds.",
					responses: {
						"200": {
							description: "Usage record retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: usageRecordResponseOpenApiSchema,
								},
							},
						},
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
							description: "Usage record not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"USAGE_RECORD_NOT_FOUND",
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
			const startedAt = realClock.now().getTime();
			const route = "/usage_records/:id";
			const { id } = ctx.params;

			try {
				const usageRecord =
					await ctx.context.internalAdapter.findUsageRecordById(id);
				if (!usageRecord) {
					throw new ApiError(
						`Usage record ${id} not found`,
						"USAGE_RECORD_NOT_FOUND",
						404,
					);
				}

				emitEvent(ctx.context, {
					type: "usage_record.retrieved",
					data: buildEventData({
						domain: "usage_record",
						action: "retrieved",
						resource: usageRecord,
						request: getUsageRecordRequestMeta(ctx, route, startedAt, 200),
					}),
				});

				return ctx.json(usageRecord, { status: 200 });
			} catch (error) {
				emitUsageRecordFailure(ctx, {
					type: "usage_record.retrieve_failed",
					route,
					startedAt,
					error,
					usageRecordId: id,
				});
				throw error;
			}
		},
	);
export const cancelUsageRecord = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/usage_records/:id/cancel",
		{
			method: "POST",
			operationId: "cancelUsageRecord",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: usageRecordRetrieveSchema,
			metadata: {
				openapi: openapi({
					summary: "Cancel a usage record",
					tags: ["Usage Records"],
					description:
						"Cancel a usage record within 24 hours of recording it, while its billing period is not invoiced. " +
						"A canceled record leaves invoices, usage limits and the usage record list, and keeps canceled_at. " +
						"Canceling a canceled record returns it unchanged. A record created more than 24 hours ago is " +
						"refused (409 USAGE_RECORD_CANCEL_WINDOW_CLOSED), and one dated in an invoiced billing period is " +
						"refused (409 USAGE_RECORD_PERIOD_INVOICED).",
					responses: {
						"200": {
							description: "Usage record canceled",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: usageRecordResponseOpenApiSchema,
								},
							},
						},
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
							description: "Usage record not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"USAGE_RECORD_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"The record was created more than 24 hours ago, or its billing period is invoiced",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"USAGE_RECORD_CANCEL_WINDOW_CLOSED",
										"USAGE_RECORD_PERIOD_INVOICED",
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
			const startedAt = realClock.now().getTime();
			const route = "/usage_records/:id/cancel";
			const { id } = ctx.params;
			const { internalAdapter } = ctx.context;

			try {
				const existing = await internalAdapter.findUsageRecordById(id);
				if (!existing) {
					throw new ApiError(
						`Usage record ${id} not found`,
						"USAGE_RECORD_NOT_FOUND",
						404,
					);
				}
				const subscription = await internalAdapter.findSubscriptionById(
					existing.subscription_id,
				);
				const clock = await resolveRowClock(
					internalAdapter,
					subscription?.test_clock_id ?? null,
				);
				const canceled = await runWithClock(clock, () =>
					internalAdapter.cancelUsageRecord(id),
				);
				if (!canceled) {
					throw new ApiError(
						`Usage record ${id} not found`,
						"USAGE_RECORD_NOT_FOUND",
						404,
					);
				}
				if (subscription && !existing.canceled_at) {
					await runWithClock(clock, () =>
						reportUsageCapRelease(ctx, {
							customer_id: subscription.customer_id,
							subscription_item_id: canceled.subscription_item_id,
						}),
					);
					emitEvent(ctx.context, {
						type: "usage_record.canceled",
						data: buildEventData({
							domain: "usage_record",
							action: "canceled",
							resource: canceled,
							request: getUsageRecordRequestMeta(ctx, route, startedAt, 200),
							related: {
								subscriptionId: subscription.id,
								subscriptionItemId: canceled.subscription_item_id,
							},
						}),
					});
				}
				return ctx.json(canceled, { status: 200 });
			} catch (error) {
				emitUsageRecordFailure(ctx, {
					type: "usage_record.cancel_failed",
					route,
					startedAt,
					error,
					usageRecordId: id,
				});
				throw error;
			}
		},
	);
export const listUsageRecords = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/usage_records",
		{
			method: "GET",
			operationId: "listUsageRecords",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: usageRecordListSchema,
			metadata: {
				$Infer: {
					query: {} as UsageRecordListRequest,
				},
				openapi: openapi({
					summary: "List usage records",
					tags: ["Usage Records"],
					description:
						"List usage records with optional filtering by subscription, subscription item, " +
						"and time range. Results are sorted by recorded_at descending. " +
						"Canceled records are not listed. " +
						"Use recorded_at_gte and recorded_at_lte to query a specific billing period.",
					parameters: [
						{
							name: "subscription_id",
							in: "query",
							required: false,
							schema: publicIdOpenApi("sub"),
							description: "Filter by subscription ID",
						},
						{
							name: "subscription_item_id",
							in: "query",
							required: false,
							schema: publicIdOpenApi("si"),
							description: "Filter by subscription item ID",
						},
						{
							name: "recorded_at_gte",
							in: "query",
							required: false,
							schema: { type: "integer", minimum: 0, maximum: 253_402_300_799 },
							description:
								"Only return usage records recorded at or after this Unix timestamp",
						},
						{
							name: "recorded_at_lte",
							in: "query",
							required: false,
							schema: { type: "integer", minimum: 0, maximum: 253_402_300_799 },
							description:
								"Only return usage records recorded at or before this Unix timestamp",
						},
						{
							name: "limit",
							in: "query",
							required: false,
							schema: {
								type: "integer",
								minimum: 1,
								maximum: 100,
								default: "10",
							},
							description: "Number of results to return (1-100)",
						},
						{
							name: "starting_after",
							in: "query",
							required: false,
							schema: publicIdOpenApi("mbur"),
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: publicIdOpenApi("mbur"),
							description: endingBeforeDescription,
						},
					],
					responses: {
						"200": {
							description: "Usage records retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											object: { type: "string", enum: ["list"] },
											data: {
												type: "array",
												items: usageRecordResponseOpenApiSchema,
											},
											has_more: {
												type: "boolean",
												description:
													"Whether there are more results available after this page",
											},
											url: { type: "string" },
										},
										required: ["object", "data", "has_more", "url"],
									},
								},
							},
						},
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
			const startedAt = realClock.now().getTime();
			const route = "/usage_records";
			const {
				subscription_id,
				subscription_item_id,
				limit,
				starting_after,
				ending_before,
				recorded_at_gte,
				recorded_at_lte,
			} = ctx.query;

			try {
				const result = await ctx.context.internalAdapter.listUsageRecords(
					limit,
					starting_after,
					ending_before,
					{
						subscription_id: subscription_id,
						subscription_item_id: subscription_item_id,
						recorded_at_gte: recorded_at_gte,
						recorded_at_lte: recorded_at_lte,
					},
				);

				emitEvent(ctx.context, {
					type: "usage_record.listed",
					data: buildEventData({
						domain: "usage_record",
						action: "listed",
						resource: null,
						request: getUsageRecordRequestMeta(ctx, route, startedAt, 200),
						details: {
							query: {
								subscription_id: subscription_id ?? null,
								subscription_item_id: subscription_item_id ?? null,
								recorded_at_gte: recorded_at_gte ?? null,
								recorded_at_lte: recorded_at_lte ?? null,
								starting_after: starting_after ?? null,
								ending_before: ending_before ?? null,
								limit,
							},
							count: result.data.length,
							hasMore: result.has_more,
						},
					}),
				});

				return ctx.json(result, { status: 200 });
			} catch (error) {
				emitUsageRecordFailure(ctx, {
					type: "usage_record.list_failed",
					route,
					startedAt,
					error,
					input: {
						subscription_id: subscription_id ?? null,
						subscription_item_id: subscription_item_id ?? null,
						recorded_at_gte: recorded_at_gte ?? null,
						recorded_at_lte: recorded_at_lte ?? null,
						starting_after: starting_after ?? null,
						ending_before: ending_before ?? null,
						limit,
					},
				});
				throw error;
			}
		},
	);
