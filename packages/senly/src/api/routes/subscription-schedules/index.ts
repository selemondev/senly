import { ApiError } from "@senly/errors";
import {
	AuditAction,
	AuditActor,
	EventsEnum,
	SubscriptionScheduleStatus,
	SubscriptionStatus,
} from "@senly/shared";

import {
	commonHeaders,
	endingBeforeDescription,
	startingAfterDescription,
} from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { emitEvent } from "@/core/api/utils/emit-events";
import type {
	SenlyErrorEventMeta,
	SenlyRequestEventMeta,
} from "@/core/api/utils/event-schema";
import { buildEventData } from "@/core/api/utils/event-schema";
import { openapi, publicIdOpenApi } from "@/core/api/utils/openapi";
import {
	errorSchema,
	internalErrorResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
} from "@/core/api/utils/openapi-responses";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { getDurationMs } from "@/core/api/utils/request-timing";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { realClock, runWithClock } from "@/core/context/clock";
import { violatesConstraint } from "@/core/idempotency";
import { refuseUnsellablePrice } from "@/core/prices/availability";
import type {
	EventResponse,
	SubscriptionResponse,
	SubscriptionScheduleCreateRequest,
	SubscriptionScheduleListRequest,
	SubscriptionScheduleResponse,
	SubscriptionSchedulePhaseRequest,
	SubscriptionScheduleUpdateRequest,
} from "@/core/schemas";
import {
	SUBSCRIPTION_SCHEDULE_MAX_PHASES,
	subscriptionScheduleCreateSchema,
	subscriptionScheduleListSchema,
	subscriptionScheduleRetrieveSchema,
	subscriptionScheduleUpdateSchema,
} from "@/core/schemas";
import {
	subscriptionScheduleEditedEvent,
	subscriptionScheduleEvent,
} from "@/core/subscriptions/schedule-events";
import { schedulePriceProblem } from "@/core/subscriptions/schedule-phases";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { Metadata } from "@/core/utils/metadata";
import { getAuditIpAddress } from "@/core/utils/request-ip";

import { createPaymentEndpoint } from "../..";

type ScheduleRouteContext = {
	context: PaymentContext & { requestId?: string };
	request?: Request;
};

const requestMeta = (
	ctx: ScheduleRouteContext,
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

const apiEventMeta = (event: EventResponse | null) =>
	event
		? {
				id: event.id,
				type: event.type,
				objectType: event.object_type ?? null,
				objectId: event.object_id ?? null,
				apiVersion: event.api_version ?? null,
			}
		: null;

const errorMeta = (cause: unknown): SenlyErrorEventMeta =>
	cause instanceof ApiError
		? {
				name: cause.name,
				message: cause.message,
				code: cause.errorCode,
				statusCode: Number(cause.statusCode),
			}
		: {
				name: cause instanceof Error ? cause.name : "Error",
				message: cause instanceof Error ? cause.message : String(cause),
				code: "INTERNAL_SERVER_ERROR",
				statusCode: 500,
			};

const auditContext = (ctx: ScheduleRouteContext, apiVersion: string) => ({
	api_version: apiVersion,
	ip_address: getAuditIpAddress(ctx.request, ctx.context.options),
	user_agent: ctx.request?.headers.get("user-agent") ?? undefined,
	...(ctx.context.requestId
		? { metadata: { request_id: ctx.context.requestId } }
		: {}),
});

/** Records a failed schedule request as a runtime `subscription_schedule.*_failed` event. */
export const emitSubscriptionScheduleFailure = (
	ctx: ScheduleRouteContext,
	options: {
		action: string;
		route: string;
		startedAt: number;
		error: unknown;
		resourceId?: string;
		input?: Record<string, unknown>;
	},
) => {
	const meta = errorMeta(options.error);
	emitEvent(ctx.context, {
		type: `subscription_schedule.${options.action}`,
		data: buildEventData({
			domain: "subscription_schedule",
			action: options.action,
			outcome: "failed",
			resource: options.resourceId ? { id: options.resourceId } : null,
			request: requestMeta(
				ctx,
				options.route,
				options.startedAt,
				meta.statusCode,
			),
			details: { input: options.input ?? null },
			error: meta,
		}),
	});
};

const pendingScheduleExists = (subscriptionId: string) =>
	new ApiError(
		`Subscription '${subscriptionId}' already has a pending schedule`,
		"SUBSCRIPTION_SCHEDULE_EXISTS",
		409,
	);

const requireSchedulableSubscription = (subscription: SubscriptionResponse) => {
	if (
		subscription.status !== SubscriptionStatus.ACTIVE &&
		subscription.status !== SubscriptionStatus.TRIALING
	) {
		throw new ApiError(
			`Subscription '${subscription.id}' is '${subscription.status}'; only ACTIVE or TRIALING subscriptions take scheduled changes`,
			"SUBSCRIPTION_NOT_ACTIVE",
			400,
		);
	}
};

const refuseUnschedulablePrices = async (
	internalAdapter: PaymentContext["internalAdapter"],
	subscription: SubscriptionResponse,
	phases: SubscriptionSchedulePhaseRequest[],
) => {
	const priceIds = [
		...new Set(
			phases.flatMap((phase) => phase.items.map((item) => item.price_id)),
		),
	];
	const prices = await Promise.all(
		priceIds.map(async (price_id) => ({
			price_id,
			price: await internalAdapter.findPriceById(price_id, {
				includeArchived: true,
			}),
		})),
	);
	const problem = schedulePriceProblem(
		prices,
		subscription.items[0]?.price ?? null,
		new Set(subscription.items.map((item) => item.price.id)),
	);
	if (problem)
		throw new ApiError(problem.message, problem.code, problem.status);
	for (const { price_id, price } of prices) {
		if (
			price &&
			!subscription.items.some((item) => item.price.id === price.id)
		) {
			await refuseUnsellablePrice(internalAdapter, price_id, price);
		}
	}
};

/** Schedules item changes on an ACTIVE or TRIALING subscription, starting at its current period end. */
export const scheduleSubscriptionPhases = async (
	ctx: ScheduleRouteContext,
	subscription: SubscriptionResponse,
	input: {
		phases: SubscriptionSchedulePhaseRequest[];
		metadata?: Metadata;
		route: string;
		startedAt: number;
	},
): Promise<SubscriptionScheduleResponse> => {
	requireSchedulableSubscription(subscription);

	const { internalAdapter } = ctx.context;
	if (await internalAdapter.findPendingSubscriptionSchedule(subscription.id)) {
		throw pendingScheduleExists(subscription.id);
	}

	await refuseUnschedulablePrices(internalAdapter, subscription, input.phases);

	return runWithClock(
		await resolveRowClock(internalAdapter, subscription.test_clock_id),
		async () => {
			const { result: schedule, event } = await atomicStateChange(
				ctx.context.adapter,
				internalAdapter,
				{
					execute: () =>
						internalAdapter.createSubscriptionSchedule({
							subscription_id: subscription.id,
							customer_id: subscription.customer_id,
							phases: input.phases.map((phase) => ({
								iterations: phase.iterations ?? null,
								items: phase.items,
							})),
							metadata: input.metadata,
						}),
					event: (created) =>
						subscriptionScheduleEvent(
							EventsEnum.SUBSCRIPTION_SCHEDULE_CREATED,
							created,
							{
								apiVersion: ctx.context.version,
								requestId: ctx.context.requestId,
							},
						),
					afterEvent: async ({ result, event }) => {
						await internalAdapter.createAuditLog({
							action: AuditAction.CREATE,
							actor_type: AuditActor.API,
							object_type: "subscription_schedule",
							object_id: result.id,
							changes: { after: result },
							...auditContext(ctx, event.api_version),
						});
					},
				},
			).catch((error: unknown) => {
				if (violatesConstraint(error, "subscription_schedule_pending_idx")) {
					throw pendingScheduleExists(subscription.id);
				}
				throw error;
			});

			await runPostCommitEffects(ctx, {
				event,
				scope: "subscription_schedule.create",
				task: async () => {
					emitEvent(ctx.context, {
						type: "subscription_schedule.created",
						data: buildEventData({
							domain: "subscription_schedule",
							action: "created",
							resource: schedule,
							request: requestMeta(ctx, input.route, input.startedAt, 201),
							apiEvent: apiEventMeta(event),
							related: {
								subscription: {
									id: subscription.id,
									status: subscription.status,
								},
							},
						}),
					});
				},
			});

			return schedule;
		},
	);
};

const phaseItemsOpenApi = {
	type: "array",
	minItems: 1,
	items: {
		type: "object",
		required: ["price_id"],
		properties: {
			price_id: publicIdOpenApi("price"),
			quantity: { type: "integer", minimum: 1, default: 1 },
		},
	},
	description:
		"The subscription's full item list for the phase. Each price appears once.",
};

const scheduleExample = {
	id: "ss_01923f3a-7c2e-7000-8000-000000000050",
	object: "subscription_schedule",
	subscription_id: "sub_01923f3a-7c2e-7000-8000-000000000010",
	customer_id: "cus_01923f3a-7c2e-7000-8000-000000000001",
	status: "PENDING",
	phases: [
		{
			start_date: 1759276800,
			end_date: null,
			iterations: null,
			items: [
				{ price_id: "price_01923f3a-7c2e-7000-8000-000000000020", quantity: 1 },
			],
			applied_at: null,
		},
	],
	next_phase_at: 1759276800,
	completed_at: null,
	canceled_at: null,
	failed_at: null,
	last_error: null,
	metadata: {},
	created_at: 1756684800,
	updated_at: 1756684800,
};

const scheduleNotFound = (id: string) =>
	new ApiError(
		`No subscription schedule found with id: '${id}'`,
		"SUBSCRIPTION_SCHEDULE_NOT_FOUND",
		404,
	);

export const createSubscriptionSchedule = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/subscription_schedules",
		{
			method: "POST",
			operationId: "createSubscriptionSchedule",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: subscriptionScheduleCreateSchema,
			metadata: {
				$Infer: { body: {} as SubscriptionScheduleCreateRequest },
				openapi: openapi({
					summary: "Create a subscription schedule",
					tags: ["Subscription Schedules"],
					description:
						"Schedule item changes for an ACTIVE or TRIALING subscription. The first phase starts at the current period end; each later phase starts after the previous phase's iterations. At each phase start the renewal replaces the subscription's items, then bills the new period at the new prices. A subscription has at most one PENDING schedule.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["subscription_id", "phases"],
									properties: {
										subscription_id: publicIdOpenApi("sub"),
										phases: {
											type: "array",
											minItems: 1,
											maxItems: SUBSCRIPTION_SCHEDULE_MAX_PHASES,
											items: {
												type: "object",
												required: ["items"],
												properties: {
													items: phaseItemsOpenApi,
													iterations: {
														type: "integer",
														minimum: 1,
														description:
															"Billing periods the phase lasts. Required on every phase except the last; the last phase runs until the subscription changes again.",
													},
												},
											},
										},
										metadata: {
											type: "object",
											additionalProperties: {
												oneOf: [{ type: "string" }, { type: "number" }],
											},
										},
									},
								},
								example: {
									subscription_id: "sub_01923f3a-7c2e-7000-8000-000000000010",
									phases: [
										{
											items: [
												{
													price_id:
														"price_01923f3a-7c2e-7000-8000-000000000020",
													quantity: 1,
												},
											],
										},
									],
								},
							},
						},
					},
					responses: {
						"201": {
							description: "Subscription schedule created",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: { $ref: "#/components/schemas/SubscriptionSchedule" },
									example: scheduleExample,
								},
							},
						},
						"400": {
							description: "Invalid request",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"VALIDATION_ERROR",
										"SUBSCRIPTION_NOT_ACTIVE",
										"PRICE_NOT_ACTIVE",
										"PRODUCT_NOT_ACTIVE",
										"PRICE_NOT_RECURRING",
										"PRICE_BILLING_INTERVAL_MISMATCH",
									]),
								},
							},
						},
						"404": {
							description: "Resource not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"SUBSCRIPTION_NOT_FOUND",
										"PRICE_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description: "The subscription already has a pending schedule",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"SUBSCRIPTION_SCHEDULE_EXISTS",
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
			const route = "/subscription_schedules";
			const { subscription_id, phases, metadata } = ctx.body;
			try {
				const subscription =
					await ctx.context.internalAdapter.findSubscriptionById(
						subscription_id,
					);
				if (!subscription) {
					throw new ApiError(
						`No subscription found with id: '${subscription_id}'`,
						"SUBSCRIPTION_NOT_FOUND",
						404,
					);
				}
				const schedule = await scheduleSubscriptionPhases(ctx, subscription, {
					phases,
					metadata,
					route,
					startedAt,
				});
				return ctx.json(schedule, { status: 201 });
			} catch (error) {
				emitSubscriptionScheduleFailure(ctx, {
					action: "create_failed",
					route,
					startedAt,
					error,
					input: ctx.body,
				});
				throw error;
			}
		},
	);

export const retrieveSubscriptionSchedule = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/subscription_schedules/:id",
		{
			method: "GET",
			operationId: "retrieveSubscriptionSchedule",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: subscriptionScheduleRetrieveSchema,
			metadata: {
				openapi: openapi({
					summary: "Retrieve a subscription schedule",
					tags: ["Subscription Schedules"],
					description:
						"Retrieve a subscription schedule with its phases, the time of the next phase and its status.",
					responses: {
						"200": {
							description: "Subscription schedule",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: { $ref: "#/components/schemas/SubscriptionSchedule" },
									example: scheduleExample,
								},
							},
						},
						"404": {
							description: "Subscription schedule not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"SUBSCRIPTION_SCHEDULE_NOT_FOUND",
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
			const schedule =
				await ctx.context.internalAdapter.findSubscriptionScheduleById(
					ctx.params.id,
				);
			if (!schedule) throw scheduleNotFound(ctx.params.id);
			return ctx.json(schedule);
		},
	);

export const listSubscriptionSchedules = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/subscription_schedules",
		{
			method: "GET",
			operationId: "listSubscriptionSchedules",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: subscriptionScheduleListSchema,
			metadata: {
				$Infer: { query: {} as SubscriptionScheduleListRequest },
				openapi: openapi({
					summary: "List subscription schedules",
					tags: ["Subscription Schedules"],
					description:
						"List subscription schedules, newest first. Filter by subscription, customer or status.",
					parameters: [
						{
							name: "subscription_id",
							in: "query",
							schema: publicIdOpenApi("sub"),
						},
						{
							name: "customer_id",
							in: "query",
							schema: publicIdOpenApi("cus"),
						},
						{
							name: "status",
							in: "query",
							schema: {
								type: "string",
								enum: ["PENDING", "COMPLETED", "CANCELED", "FAILED"],
							},
						},
						{
							name: "limit",
							in: "query",
							schema: {
								type: "integer",
								minimum: 1,
								maximum: 100,
								default: 10,
							},
						},
						{
							name: "starting_after",
							in: "query",
							description: startingAfterDescription,
							schema: publicIdOpenApi("ss"),
						},
						{
							name: "ending_before",
							in: "query",
							description: endingBeforeDescription,
							schema: publicIdOpenApi("ss"),
						},
					],
					responses: {
						"200": {
							description: "A page of subscription schedules",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											object: { type: "string", enum: ["list"] },
											data: {
												type: "array",
												items: {
													$ref: "#/components/schemas/SubscriptionSchedule",
												},
											},
											has_more: { type: "boolean" },
											url: { type: "string" },
										},
									},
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
			const {
				limit,
				starting_after,
				ending_before,
				subscription_id,
				customer_id,
				status,
			} = ctx.query;
			return ctx.json(
				await ctx.context.internalAdapter.listSubscriptionSchedules(
					limit,
					starting_after,
					ending_before,
					{ subscription_id, customer_id, status },
				),
			);
		},
	);

export const cancelSubscriptionSchedule = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/subscription_schedules/:id/cancel",
		{
			method: "POST",
			operationId: "cancelSubscriptionSchedule",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: subscriptionScheduleRetrieveSchema,
			metadata: {
				openapi: openapi({
					summary: "Cancel a subscription schedule",
					tags: ["Subscription Schedules"],
					description:
						"Cancel a PENDING schedule. Phases already applied stay on the subscription; phases not yet applied never apply.",
					responses: {
						"200": {
							description: "Subscription schedule canceled",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: { $ref: "#/components/schemas/SubscriptionSchedule" },
									example: {
										...scheduleExample,
										status: "CANCELED",
										next_phase_at: null,
										canceled_at: 1757000000,
									},
								},
							},
						},
						"404": {
							description: "Subscription schedule not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"SUBSCRIPTION_SCHEDULE_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description: "The schedule is not PENDING",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"SUBSCRIPTION_SCHEDULE_NOT_PENDING",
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
			const route = "/subscription_schedules/:id/cancel";
			const { id } = ctx.params;
			const { internalAdapter } = ctx.context;
			try {
				const existing = await internalAdapter.findSubscriptionScheduleById(id);
				if (!existing) throw scheduleNotFound(id);
				const subscription = await internalAdapter.findSubscriptionById(
					existing.subscription_id,
				);
				return await runWithClock(
					await resolveRowClock(
						internalAdapter,
						subscription?.test_clock_id ?? null,
					),
					async () => {
						const { result: schedule, event } = await atomicStateChange(
							ctx.context.adapter,
							internalAdapter,
							{
								execute: async () => {
									const canceled =
										await internalAdapter.cancelSubscriptionSchedule(id);
									if (!canceled) {
										throw new ApiError(
											`Subscription schedule '${id}' is '${existing.status}' and cannot be canceled`,
											"SUBSCRIPTION_SCHEDULE_NOT_PENDING",
											409,
										);
									}
									return canceled;
								},
								event: (canceled) =>
									subscriptionScheduleEvent(
										EventsEnum.SUBSCRIPTION_SCHEDULE_CANCELED,
										canceled,
										{
											apiVersion: ctx.context.version,
											requestId: ctx.context.requestId,
										},
									),
								afterEvent: async ({ result, event }) => {
									await internalAdapter.createAuditLog({
										action: AuditAction.UPDATE,
										actor_type: AuditActor.API,
										object_type: "subscription_schedule",
										object_id: result.id,
										changes: { before: existing, after: result },
										...auditContext(ctx, event.api_version),
									});
								},
							},
						);

						await runPostCommitEffects(ctx, {
							event,
							scope: "subscription_schedule.cancel",
							task: async () => {
								emitEvent(ctx.context, {
									type: "subscription_schedule.canceled",
									data: buildEventData({
										domain: "subscription_schedule",
										action: "canceled",
										resource: schedule,
										request: requestMeta(ctx, route, startedAt, 200),
										apiEvent: apiEventMeta(event),
									}),
								});
							},
						});

						return ctx.json(schedule);
					},
				);
			} catch (error) {
				emitSubscriptionScheduleFailure(ctx, {
					action: "cancel_failed",
					route,
					startedAt,
					error,
					resourceId: id,
				});
				throw error;
			}
		},
	);

export const updateSubscriptionSchedule = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/subscription_schedules/:id",
		{
			method: "PUT",
			operationId: "updateSubscriptionSchedule",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: subscriptionScheduleRetrieveSchema,
			body: subscriptionScheduleUpdateSchema,
			metadata: {
				$Infer: { body: {} as SubscriptionScheduleUpdateRequest },
				openapi: openapi({
					summary: "Update a subscription schedule",
					tags: ["Subscription Schedules"],
					description:
						"Replace the phases of a PENDING schedule that have not applied yet. The schedule keeps its id and its events, phases already applied stay as they are, and the first replaced phase starts where the first unapplied phase started. Send the full list of phases to apply; a schedule in any other status returns SUBSCRIPTION_SCHEDULE_NOT_PENDING.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["phases"],
									properties: {
										phases: {
											type: "array",
											minItems: 1,
											maxItems: SUBSCRIPTION_SCHEDULE_MAX_PHASES,
											items: {
												type: "object",
												required: ["items"],
												properties: {
													items: phaseItemsOpenApi,
													iterations: {
														type: "integer",
														minimum: 1,
														description:
															"Billing periods the phase lasts. Required on every phase except the last; the last phase runs until the subscription changes again.",
													},
												},
											},
										},
									},
								},
								example: {
									phases: [
										{
											items: [
												{
													price_id:
														"price_01923f3a-7c2e-7000-8000-000000000020",
													quantity: 5,
												},
											],
										},
									],
								},
							},
						},
					},
					responses: {
						"200": {
							description: "Subscription schedule updated",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: { $ref: "#/components/schemas/SubscriptionSchedule" },
									example: scheduleExample,
								},
							},
						},
						"400": {
							description: "Invalid request",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"VALIDATION_ERROR",
										"SUBSCRIPTION_NOT_ACTIVE",
										"PRICE_NOT_ACTIVE",
										"PRODUCT_NOT_ACTIVE",
										"PRICE_NOT_RECURRING",
										"PRICE_BILLING_INTERVAL_MISMATCH",
									]),
								},
							},
						},
						"404": {
							description: "Resource not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"SUBSCRIPTION_SCHEDULE_NOT_FOUND",
										"SUBSCRIPTION_NOT_FOUND",
										"PRICE_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description: "The schedule is not PENDING",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"SUBSCRIPTION_SCHEDULE_NOT_PENDING",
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
			const route = "/subscription_schedules/:id";
			const { id } = ctx.params;
			const { phases } = ctx.body;
			const { internalAdapter } = ctx.context;
			const notPending = (status: string) =>
				new ApiError(
					`Subscription schedule '${id}' is '${status}' and its phases cannot be edited`,
					"SUBSCRIPTION_SCHEDULE_NOT_PENDING",
					409,
				);
			try {
				const existing = await internalAdapter.findSubscriptionScheduleById(id);
				if (!existing) throw scheduleNotFound(id);
				if (existing.status !== SubscriptionScheduleStatus.PENDING) {
					throw notPending(existing.status);
				}
				const subscription = await internalAdapter.findSubscriptionById(
					existing.subscription_id,
				);
				if (!subscription) {
					throw new ApiError(
						`No subscription found with id: '${existing.subscription_id}'`,
						"SUBSCRIPTION_NOT_FOUND",
						404,
					);
				}
				requireSchedulableSubscription(subscription);
				await refuseUnschedulablePrices(internalAdapter, subscription, phases);
				return await runWithClock(
					await resolveRowClock(internalAdapter, subscription.test_clock_id),
					async () => {
						const { result, event } = await atomicStateChange(
							ctx.context.adapter,
							internalAdapter,
							{
								execute: async () => {
									const edited =
										await internalAdapter.updateSubscriptionSchedulePhases(
											id,
											phases.map((phase) => ({
												iterations: phase.iterations ?? null,
												items: phase.items,
											})),
										);
									if (!edited) {
										throw notPending(
											(await internalAdapter.findSubscriptionScheduleById(id))
												?.status ?? existing.status,
										);
									}
									return edited;
								},
								event: ({ schedule, previous }) =>
									subscriptionScheduleEditedEvent(schedule, previous, {
										apiVersion: ctx.context.version,
										requestId: ctx.context.requestId,
									}),
								afterEvent: async ({ result, event }) => {
									await internalAdapter.createAuditLog({
										action: AuditAction.UPDATE,
										actor_type: AuditActor.API,
										object_type: "subscription_schedule",
										object_id: result.schedule.id,
										changes: {
											before: result.previous,
											after: result.schedule,
										},
										...auditContext(ctx, event.api_version),
									});
								},
							},
						);

						await runPostCommitEffects(ctx, {
							event,
							scope: "subscription_schedule.update",
							task: async () => {
								emitEvent(ctx.context, {
									type: "subscription_schedule.updated",
									data: buildEventData({
										domain: "subscription_schedule",
										action: "updated",
										resource: result.schedule,
										request: requestMeta(ctx, route, startedAt, 200),
										apiEvent: apiEventMeta(event),
									}),
								});
							},
						});

						return ctx.json(result.schedule);
					},
				);
			} catch (error) {
				emitSubscriptionScheduleFailure(ctx, {
					action: "update_failed",
					route,
					startedAt,
					error,
					resourceId: id,
					input: ctx.body,
				});
				throw error;
			}
		},
	);
