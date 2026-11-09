import { ApiError } from "@senly/errors";
import { AuditAction, AuditActor, EventsEnum, SeatStatus } from "@senly/shared";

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
import {
	idempotencyKeyParameter,
	openapi,
	publicIdOpenApi,
} from "@/core/api/utils/openapi";
import {
	errorSchema,
	internalErrorResponse,
	originForbiddenResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
	transactionalInternalErrorResponse,
	unsupportedMediaTypeResponse,
} from "@/core/api/utils/openapi-responses";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { getDurationMs } from "@/core/api/utils/request-timing";
import type { RouteIdempotency } from "@/core/api/utils/route-idempotency";
import {
	claimOptionalIdempotencyKey,
	findOptionalIdempotencyReplay,
} from "@/core/api/utils/route-idempotency";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { realClock, runWithClock } from "@/core/context/clock";
import { violatesConstraint } from "@/core/idempotency";
import type {
	SubscriptionResponse,
	SubscriptionSeatAssignRequest,
	SubscriptionSeatListRequest,
	SubscriptionSeatResponse,
} from "@/core/schemas";
import {
	subscriptionItemRetrieveSchema,
	subscriptionSeatAssignSchema,
	subscriptionSeatListSchema,
	subscriptionSeatRetrieveSchema,
} from "@/core/schemas";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

type SubscriptionSeatRouteContext = {
	context: PaymentContext & { requestId?: string };
	request?: Request;
};

const getSubscriptionSeatRequestMeta = (
	ctx: SubscriptionSeatRouteContext,
	route: string,
	startedAt: number,
	statusCode: number,
): SenlyRequestEventMeta => ({
	requestId: ctx.context.requestId ?? null,
	method: ctx.request?.method ?? null,
	route,
	statusCode,
	durationMs: getDurationMs(startedAt),
	userAgent: ctx.request?.headers.get("user-agent") ?? null,
	forwardedFor: ctx.request?.headers.get("x-forwarded-for") ?? null,
	realIp: ctx.request?.headers.get("x-real-ip") ?? null,
});

const getSubscriptionSeatApiEventMeta = (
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

const emitSubscriptionSeatFailure = (
	ctx: SubscriptionSeatRouteContext,
	options: {
		type: string;
		route: string;
		startedAt: number;
		error: unknown;
		seatId?: string | null;
		itemId?: string | null;
		input?: Record<string, unknown>;
	},
) => {
	const errorMeta = getErrorMeta(options.error);

	emitEvent(ctx.context, {
		type: options.type,
		data: buildEventData({
			domain: "subscription_seat",
			action: options.type.replace(/^subscription_seat\./, ""),
			outcome: "failed",
			resource: options.seatId ? { id: options.seatId } : null,
			request: getSubscriptionSeatRequestMeta(
				ctx,
				options.route,
				options.startedAt,
				errorMeta.statusCode,
			),
			details: {
				input: options.input ?? null,
				subscription_item_id: options.itemId ?? null,
			},
			error: errorMeta,
		}),
	});
};

const ensureSubscriptionSeatable = (subscription: SubscriptionResponse) => {
	if (subscription.status !== "ACTIVE" && subscription.status !== "TRIALING") {
		throw new ApiError(
			`Subscription '${subscription.id}' is '${subscription.status}' and cannot have seats assigned`,
			"SEAT_SUBSCRIPTION_NOT_ACTIVE",
			400,
		);
	}
};

const isSeatAlreadyAssignedConflict = (cause: unknown): boolean =>
	violatesConstraint(cause, "subscription_seats_assigned_idx");

const subscriptionSeatResponseOpenApiSchema: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		id: { type: "string" },
		object: { type: "string", enum: ["subscription_seat"] },
		subscription_item_id: { type: "string" },
		external_seat_id: { type: "string" },
		status: { type: "string", enum: Object.values(SeatStatus) },
		assigned_at: { type: "integer", description: "Unix timestamp" },
		revoked_at: {
			type: "integer",
			nullable: true,
			description: "Unix timestamp",
		},
		metadata: {
			type: "object",
			additionalProperties: {
				oneOf: [{ type: "string" }, { type: "number" }],
			},
		},
		created_at: { type: "integer", description: "Unix timestamp" },
		updated_at: {
			type: "integer",
			nullable: true,
			description: "Unix timestamp",
		},
	},
	required: [
		"id",
		"object",
		"subscription_item_id",
		"external_seat_id",
		"status",
		"assigned_at",
		"metadata",
		"created_at",
	],
};

export const assignSubscriptionSeat = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/subscription_items/:id/seats",
		{
			method: "POST",
			operationId: "assignSubscriptionSeat",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			params: subscriptionItemRetrieveSchema,
			body: subscriptionSeatAssignSchema,
			metadata: {
				$Infer: {
					body: {} as SubscriptionSeatAssignRequest,
				},
				openapi: openapi({
					summary: "Assign a subscription seat",
					tags: ["Subscription Seats"],
					description:
						"Assign a seat to a subscription item. The number of ASSIGNED seats " +
						"may not exceed the subscription item's quantity. Re-assigning an " +
						"external_seat_id that was previously revoked creates a new seat row. " +
						"A retry with the same Idempotency-Key and body returns the first response; " +
						"the same key with a different body returns 422 IDEMPOTENCY_KEY_REUSE.",
					parameters: [idempotencyKeyParameter(false)],
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["external_seat_id"],
									properties: {
										external_seat_id: {
											type: "string",
											maxLength: 255,
											description:
												"Your identifier for the seat holder (user id, email, etc.)",
										},
										metadata: {
											type: "object",
											additionalProperties: {
												oneOf: [{ type: "string" }, { type: "number" }],
											},
										},
									},
								},
							},
						},
					},
					responses: {
						"201": {
							description: "Seat assigned successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: subscriptionSeatResponseOpenApiSchema,
								},
							},
						},
						"400": {
							description:
								"Invalid request or Idempotency-Key, or the subscription is not active",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"IDEMPOTENCY_KEY_REQUIRED",
											"IDEMPOTENCY_KEY_TOO_LONG",
											"SEAT_SUBSCRIPTION_NOT_ACTIVE",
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
								"Seat limit reached, or the external_seat_id is already assigned",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"IDEMPOTENCY_IN_PROGRESS",
										"IDEMPOTENCY_OWNERSHIP_LOST",
										"IDEMPOTENCY_RECORD_EXPIRED",
										"SEAT_ALREADY_ASSIGNED",
										"SEAT_LIMIT_REACHED",
									]),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"422": {
							description: "Idempotency key reused with a different request",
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
						"500": transactionalInternalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const route = "/subscription_items/:id/seats";
			const { id } = ctx.params;
			const { external_seat_id, metadata } = ctx.body;
			let idempotency: RouteIdempotency<SubscriptionSeatResponse> | undefined;

			try {
				const idempotencyRequest = {
					scope: `subscription_seat.assign:${id}`,
					request: ctx.body,
				};
				const replay =
					await findOptionalIdempotencyReplay<SubscriptionSeatResponse>(
						ctx,
						idempotencyRequest,
					);
				if (replay) {
					return ctx.json(replay.body, { status: replay.status ?? 201 });
				}

				const item =
					await ctx.context.internalAdapter.findSubscriptionItemById(id);

				if (!item) {
					throw new ApiError(
						`No subscription item found with id: '${id}'`,
						"SUBSCRIPTION_ITEM_NOT_FOUND",
						404,
					);
				}

				const subscription =
					await ctx.context.internalAdapter.findSubscriptionById(
						item.subscription_id,
					);

				if (!subscription) {
					throw new ApiError(
						`No subscription found with id: '${item.subscription_id}'`,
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
						ensureSubscriptionSeatable(subscription);

						idempotency =
							await claimOptionalIdempotencyKey<SubscriptionSeatResponse>(
								ctx,
								idempotencyRequest,
							);
						if (idempotency.replay) {
							return ctx.json(idempotency.replay.body, {
								status: idempotency.replay.status ?? 201,
							});
						}
						const claimed = idempotency;

						const { result, event } =
							await atomicStateChange<SubscriptionSeatResponse>(
								ctx.context.adapter,
								ctx.context.internalAdapter,
								{
									requireTransaction: claimed.hasKey,
									execute: () =>
										ctx.context.internalAdapter.assignSubscriptionSeat({
											subscription_item_id: id,
											external_seat_id,
											metadata,
										}),
									event: (seat) => ({
										type: EventsEnum.SUBSCRIPTION_SEAT_ASSIGNED,
										data: { subscription_seat: seat },
										object_type: "subscription_seat",
										object_id: seat.id,
										api_version: ctx.context.version,
										request_id: ctx.context.requestId,
										idempotency_key: generateEventIdempotencyKey(
											EventsEnum.SUBSCRIPTION_SEAT_ASSIGNED,
											seat.id,
										),
									}),
									afterEvent: async ({ result: seat, event }) => {
										await ctx.context.internalAdapter.createAuditLog({
											action: AuditAction.CREATE,
											actor_type: AuditActor.API,
											object_type: "subscription_seat",
											object_id: seat.id,
											changes: { after: seat },
											api_version: event.api_version,
											ip_address:
												ctx.request?.headers.get("x-forwarded-for") ??
												ctx.request?.headers.get("x-real-ip") ??
												undefined,
											user_agent:
												ctx.request?.headers.get("user-agent") ?? undefined,
											metadata: { request_id: ctx.context.requestId },
										});
										await claimed.complete(seat, 201);
									},
								},
							);

						await runPostCommitEffects(ctx, {
							event,
							scope: "subscription_seat.assign",
							task: async () => {
								emitEvent(ctx.context, {
									type: "subscription_seat.assigned",
									data: buildEventData({
										domain: "subscription_seat",
										action: "assigned",
										resource: result,
										request: getSubscriptionSeatRequestMeta(
											ctx,
											route,
											startedAt,
											201,
										),
										apiEvent: getSubscriptionSeatApiEventMeta(event),
										related: {
											subscription: {
												id: subscription.id,
												status: subscription.status,
											},
											subscription_item: {
												id: item.id,
												quantity: item.quantity,
											},
										},
									}),
								});
							},
						});

						return ctx.json(result, { status: 201 });
					},
				);
			} catch (error) {
				const failure = isSeatAlreadyAssignedConflict(error)
					? new ApiError(
							`Seat '${external_seat_id}' is already assigned to this subscription item`,
							"SEAT_ALREADY_ASSIGNED",
							409,
						)
					: error;
				const refusal = idempotency ? await idempotency.fail(failure) : failure;
				emitSubscriptionSeatFailure(ctx, {
					type: "subscription_seat.assign_failed",
					route,
					startedAt,
					error: failure,
					itemId: id,
					input: ctx.body,
				});
				throw refusal;
			}
		},
	);

export const revokeSubscriptionSeat = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/subscription_items/:id/seats/:seatId",
		{
			method: "DELETE",
			operationId: "revokeSubscriptionSeat",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.delete],
			params: subscriptionSeatRetrieveSchema,
			metadata: {
				openapi: openapi({
					summary: "Revoke a subscription seat",
					tags: ["Subscription Seats"],
					description:
						"Revoke a seat. Transitions the seat from ASSIGNED to REVOKED and " +
						"frees capacity. Revoking an already-revoked seat returns a 409.",
					responses: {
						"200": {
							description: "Seat revoked successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: subscriptionSeatResponseOpenApiSchema,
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
							description: "Seat not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"SEAT_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description: "Seat is already revoked",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"SEAT_ALREADY_REVOKED",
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
			const route = "/subscription_items/:id/seats/:seatId";
			const { id, seatId } = ctx.params;

			try {
				const existing =
					await ctx.context.internalAdapter.findSubscriptionSeatById(seatId);

				if (!existing || existing.subscription_item_id !== id) {
					throw new ApiError(
						`No seat found with id: '${seatId}' on subscription item '${id}'`,
						"SEAT_NOT_FOUND",
						404,
					);
				}
				const item =
					await ctx.context.internalAdapter.findSubscriptionItemById(id);
				const subscription = item
					? await ctx.context.internalAdapter.findSubscriptionById(
							item.subscription_id,
						)
					: null;
				return await runWithClock(
					subscription
						? await resolveRowClock(
								ctx.context.internalAdapter,
								subscription.test_clock_id,
							)
						: realClock,
					async () => {
						const { result, event } =
							await atomicStateChange<SubscriptionSeatResponse>(
								ctx.context.adapter,
								ctx.context.internalAdapter,
								{
									execute: async () => {
										const revoked =
											await ctx.context.internalAdapter.revokeSubscriptionSeat(
												seatId,
											);

										if (!revoked) {
											throw new ApiError(
												`Seat '${seatId}' is already revoked`,
												"SEAT_ALREADY_REVOKED",
												409,
											);
										}

										return revoked;
									},
									event: (seat) => ({
										type: EventsEnum.SUBSCRIPTION_SEAT_REVOKED,
										data: { subscription_seat: seat },
										object_type: "subscription_seat",
										object_id: seat.id,
										api_version: ctx.context.version,
										request_id: ctx.context.requestId,
										idempotency_key: generateEventIdempotencyKey(
											EventsEnum.SUBSCRIPTION_SEAT_REVOKED,
											seat.id,
										),
									}),
									afterEvent: async ({ result: seat, event }) => {
										await ctx.context.internalAdapter.createAuditLog({
											action: AuditAction.UPDATE,
											actor_type: AuditActor.API,
											object_type: "subscription_seat",
											object_id: seat.id,
											changes: { before: existing, after: seat },
											api_version: event.api_version,
											ip_address:
												ctx.request?.headers.get("x-forwarded-for") ??
												ctx.request?.headers.get("x-real-ip") ??
												undefined,
											user_agent:
												ctx.request?.headers.get("user-agent") ?? undefined,
											metadata: { request_id: ctx.context.requestId },
										});
									},
								},
							);

						await runPostCommitEffects(ctx, {
							event,
							scope: "subscription_seat.revoke",
							task: async () => {
								emitEvent(ctx.context, {
									type: "subscription_seat.revoked",
									data: buildEventData({
										domain: "subscription_seat",
										action: "revoked",
										resource: result,
										request: getSubscriptionSeatRequestMeta(
											ctx,
											route,
											startedAt,
											200,
										),
										apiEvent: getSubscriptionSeatApiEventMeta(event),
										related: {
											subscription_item: { id },
										},
									}),
								});
							},
						});

						return ctx.json(result, { status: 200 });
					},
				);
			} catch (error) {
				emitSubscriptionSeatFailure(ctx, {
					type: "subscription_seat.revoke_failed",
					route,
					startedAt,
					error,
					seatId,
					itemId: id,
				});
				throw error;
			}
		},
	);

export const listSubscriptionSeats = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/subscription_items/:id/seats",
		{
			method: "GET",
			operationId: "listSubscriptionSeats",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: subscriptionItemRetrieveSchema,
			query: subscriptionSeatListSchema,
			metadata: {
				$Infer: {
					query: {} as SubscriptionSeatListRequest,
				},
				openapi: openapi({
					summary: "List subscription seats",
					tags: ["Subscription Seats"],
					description:
						"List seats for a subscription item, optionally filtered by status.",
					parameters: [
						{
							name: "status",
							in: "query",
							required: false,
							schema: { type: "string", enum: Object.values(SeatStatus) },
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
						},
						{
							name: "starting_after",
							in: "query",
							required: false,
							schema: publicIdOpenApi("seat"),
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: publicIdOpenApi("seat"),
							description: endingBeforeDescription,
						},
					],
					responses: {
						"200": {
							description: "A paginated list of subscription seats",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											object: { type: "string", enum: ["list"] },
											data: {
												type: "array",
												items: subscriptionSeatResponseOpenApiSchema,
											},
											has_more: { type: "boolean" },
											url: { type: "string" },
										},
										required: ["object", "data", "has_more", "url"],
									},
								},
							},
						},
						"400": {
							description: "Invalid path parameter or query parameter",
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
						"404": {
							description: "Subscription item not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"SUBSCRIPTION_ITEM_NOT_FOUND",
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
			const route = "/subscription_items/:id/seats";
			const { id } = ctx.params;
			const { status, limit, starting_after, ending_before } = ctx.query;

			try {
				const item =
					await ctx.context.internalAdapter.findSubscriptionItemById(id);

				if (!item) {
					throw new ApiError(
						`No subscription item found with id: '${id}'`,
						"SUBSCRIPTION_ITEM_NOT_FOUND",
						404,
					);
				}

				const seats = await ctx.context.internalAdapter.listSubscriptionSeats(
					id,
					limit,
					starting_after,
					ending_before,
					{ status },
				);

				emitEvent(ctx.context, {
					type: "subscription_seat.listed",
					data: buildEventData({
						domain: "subscription_seat",
						action: "listed",
						request: getSubscriptionSeatRequestMeta(ctx, route, startedAt, 200),
						details: {
							subscription_item_id: id,
							filters: { status, limit, starting_after, ending_before },
							summary: {
								count: seats.data.length,
								hasMore: seats.has_more,
							},
						},
					}),
				});

				return ctx.json(seats, { status: 200 });
			} catch (error) {
				emitSubscriptionSeatFailure(ctx, {
					type: "subscription_seat.list_failed",
					route,
					startedAt,
					error,
					itemId: id,
					input: { status, limit, starting_after, ending_before },
				});
				throw error;
			}
		},
	);
