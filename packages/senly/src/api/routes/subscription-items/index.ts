import { isDeepStrictEqual } from "node:util";

import { ApiError } from "@senly/errors";
import { AuditAction, AuditActor, EventsEnum } from "@senly/shared";

import {
	commonHeaders,
	endingBeforeDescription,
	startingAfterDescription,
} from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import {
	ensureSubscriptionModifiable,
	finalizeSubscriptionDrafts,
	startSubscriptionProrationAutoCharge,
} from "@/core/api/routes/subscriptions/index";
import { emitEvent } from "@/core/api/utils/emit-events";
import type {
	SenlyApiEventMeta,
	SenlyRequestEventMeta,
} from "@/core/api/utils/event-schema";
import { buildEventData, getErrorMeta } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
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
	claimRouteIdempotencyKey,
	findIdempotencyReplayForRoute,
} from "@/core/api/utils/route-idempotency";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { syncSubscriptionBenefits } from "@/core/benefits/plan-change";
import { realClock, runWithClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import { violatesConstraint } from "@/core/idempotency";
import type { FinalizedInvoice } from "@/core/invoices/finalize-invoice";
import { runFinalizedInvoiceEffects } from "@/core/invoices/finalize-invoice";
import {
	priceAvailability,
	refuseUnsellablePrice,
} from "@/core/prices/availability";
import type {
	SubscriptionItemCreateRequest,
	SubscriptionItemDeleteResponse,
	SubscriptionItemListRequest,
	SubscriptionItemsResponse,
	SubscriptionItemUpdateRequest,
	SubscriptionResponse,
} from "@/core/schemas";
import {
	subscriptionItemCreateSchema,
	subscriptionItemDeleteQuerySchema,
	subscriptionItemListSchema,
	subscriptionItemRetrieveSchema,
	subscriptionItemUpdateSchema,
} from "@/core/schemas";
import { SUBSCRIPTION_PRORATION_UPDATE_PURPOSE } from "@/core/subscriptions/proration";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { getAuditIpAddress } from "@/core/utils/request-ip";

import { createPaymentEndpoint } from "../..";

type SubscriptionItemRouteContext = {
	context: PaymentContext & { requestId?: string };
	request?: Request;
};

const getSubscriptionItemRequestMeta = (
	ctx: SubscriptionItemRouteContext,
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

const getSubscriptionItemApiEventMeta = (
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

const emitSubscriptionItemFailure = (
	ctx: SubscriptionItemRouteContext,
	options: {
		type: string;
		route: string;
		startedAt: number;
		error: unknown;
		itemId?: string | null;
		input?: Record<string, unknown>;
	},
) => {
	const errorMeta = getErrorMeta(options.error);

	emitEvent(ctx.context, {
		type: options.type,
		data: buildEventData({
			domain: "subscription_item",
			action: options.type.replace(/^subscription_item\./, ""),
			outcome: "failed",
			resource: options.itemId ? { id: options.itemId } : null,
			request: getSubscriptionItemRequestMeta(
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

const ensureRecurringActivePrice = async (
	ctx: SubscriptionItemRouteContext,
	subscription: SubscriptionResponse,
	priceId: string,
) => {
	const price = await ctx.context.internalAdapter.findPriceById(priceId, {
		includeArchived: true,
	});

	if (!price) {
		throw new ApiError(`Price '${priceId}' not found`, "PRICE_NOT_FOUND", 404);
	}

	if (!subscription.items.some((item) => item.price.id === price.id)) {
		await refuseUnsellablePrice(ctx.context.internalAdapter, priceId, price);
	} else if (priceAvailability(price) === "inactive") {
		throw new ApiError(
			`Price '${priceId}' is not active`,
			"PRICE_NOT_ACTIVE",
			400,
		);
	}

	if (!["RECURRING", "METERED"].includes(price.type)) {
		throw new ApiError(
			`Price '${priceId}' has no recurring billing cadence. Subscription items require recurring or metered prices.`,
			"PRICE_NOT_RECURRING",
			400,
		);
	}

	if (!price.billing_interval) {
		throw new ApiError(
			`Price '${priceId}' is missing billing interval`,
			"PRICE_NOT_RECURRING",
			400,
		);
	}

	return price;
};

const ensureSubscriptionItemCadence = (
	subscription: SubscriptionResponse,
	candidatePrice: Awaited<ReturnType<typeof ensureRecurringActivePrice>>,
	currentItemId?: string,
) => {
	const siblingItem = currentItemId
		? subscription.items.find((item) => item.id !== currentItemId)
		: null;
	const currentItem = currentItemId
		? subscription.items.find((item) => item.id === currentItemId)
		: null;
	const referenceItem = siblingItem ?? currentItem ?? subscription.items[0];

	if (!referenceItem) {
		return;
	}

	const referencePrice = referenceItem.price;
	const referenceIntervalCount = referencePrice.billing_interval_count ?? 1;
	const candidateIntervalCount = candidatePrice.billing_interval_count ?? 1;

	if (
		referencePrice.billing_interval !== candidatePrice.billing_interval ||
		referenceIntervalCount !== candidateIntervalCount
	) {
		throw new ApiError(
			`Price '${candidatePrice.id}' billing interval does not match the subscription cadence`,
			"PRICE_BILLING_INTERVAL_MISMATCH",
			400,
		);
	}
};

export const createSubscriptionItem = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/subscription_items",
		{
			method: "POST",
			operationId: "createSubscriptionItem",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: subscriptionItemCreateSchema,
			metadata: {
				$Infer: {
					body: {} as SubscriptionItemCreateRequest,
				},
				openapi: openapi({
					summary: "Create a subscription item",
					tags: ["Subscription Items"],
					description:
						"Add a new item to an existing subscription. The price must be a recurring price with the same billing interval as the subscription's other items. " +
						"A retry with the same Idempotency-Key and body returns the first response; the same key with a different body returns 422 IDEMPOTENCY_KEY_REUSE.",
					parameters: [idempotencyKeyParameter(true)],
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										subscription_id: publicIdOpenApi("sub"),
										price_id: publicIdOpenApi("price"),
										quantity: {
											type: "integer",
											minimum: 1,
											default: 1,
										},
										metadata: {
											type: "object",
											additionalProperties: {
												oneOf: [{ type: "string" }, { type: "number" }],
											},
										},
										proration_behavior: {
											type: "string",
											enum: ["CREATE_PRORATIONS", "NONE", "ALWAYS_INVOICE"],
											description:
												"How to prorate the added item for the rest of the current period. CREATE_PRORATIONS defers the adjustment to the next renewal invoice. ALWAYS_INVOICE creates and finalizes a proration invoice at once when an additional charge is due. Omitted means CREATE_PRORATIONS.",
										},
									},
									required: ["subscription_id", "price_id"],
								},
							},
						},
					},
					responses: {
						"201": {
							description: "Subscription item created successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										$ref: "#/components/schemas/SubscriptionItems",
									},
								},
							},
						},
						"400": {
							description:
								"Invalid request or Idempotency-Key, a price that is inactive, not recurring or on a different interval, or a proration charge that is invalid or above the M-PESA limit",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"BILLING_THRESHOLDS_NOT_SUPPORTED",
											"IDEMPOTENCY_KEY_REQUIRED",
											"IDEMPOTENCY_KEY_TOO_LONG",
											"INVOICE_TOTAL_NEGATIVE",
											"PAYMENT_AMOUNT_EXCEEDS_LIMIT",
											"PRICE_BILLING_INTERVAL_MISMATCH",
											"PRICE_NOT_ACTIVE",
											"PRODUCT_NOT_ACTIVE",
											"PRICE_NOT_RECURRING",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Resource not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PRICE_NOT_FOUND",
										"SUBSCRIPTION_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"The subscription is canceled, another live subscription of the customer bills the price's meter, the price bills an inactive meter, the price is tiered or volume with no tier whose up_to is null, the subscription's current period has ended before its renewal, or another live item of the subscription is on the price",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"IDEMPOTENCY_IN_PROGRESS",
										"IDEMPOTENCY_OWNERSHIP_LOST",
										"IDEMPOTENCY_RECORD_EXPIRED",
										"METER_ALREADY_SUBSCRIBED",
										"METER_INACTIVE",
										"PRICE_TIERS_INCOMPLETE",
										"SUBSCRIPTION_ALREADY_CANCELED",
										"SUBSCRIPTION_ITEM_DUPLICATE_PRICE",
										"SUBSCRIPTION_NOT_ACTIVE",
										"SUBSCRIPTION_PERIOD_PENDING_RENEWAL",
										"SUBSCRIPTION_NOT_ACTIVE",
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
			const route = "/subscription_items";
			const {
				subscription_id,
				price_id,
				quantity,
				metadata,
				proration_behavior,
			} = ctx.body;
			let idempotency: RouteIdempotency<SubscriptionItemsResponse> | undefined;

			try {
				const idempotencyRequest = {
					scope: `subscription_item.create:${subscription_id}`,
					request: ctx.body,
				};
				const replay =
					await findIdempotencyReplayForRoute<SubscriptionItemsResponse>(
						ctx,
						idempotencyRequest,
					);
				if (replay) {
					return ctx.json(replay.body, { status: replay.status ?? 201 });
				}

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

				return await runWithClock(
					await resolveRowClock(
						ctx.context.internalAdapter,
						subscription.test_clock_id,
					),
					async () => {
						ensureSubscriptionModifiable(subscription);

						const price = await ensureRecurringActivePrice(
							ctx,
							subscription,
							price_id,
						);
						ensureSubscriptionItemCadence(subscription, price);

						idempotency =
							await claimRouteIdempotencyKey<SubscriptionItemsResponse>(
								ctx,
								idempotencyRequest,
							);
						if (idempotency.replay) {
							return ctx.json(idempotency.replay.body, {
								status: idempotency.replay.status ?? 201,
							});
						}
						const claimed = idempotency;

						let finalizedInvoices: FinalizedInvoice[] = [];
						const { result, event } =
							await atomicStateChange<SubscriptionItemsResponse>(
								ctx.context.adapter,
								ctx.context.internalAdapter,
								{
									requireTransaction: true,
									execute: () =>
										ctx.context.internalAdapter.createSubscriptionItem({
											subscription_id,
											price_id,
											quantity: quantity ?? 1,
											metadata,
											proration_behavior:
												proration_behavior ?? "CREATE_PRORATIONS",
										}),
									event: (item) => ({
										type: EventsEnum.SUBSCRIPTION_ITEM_CREATED,
										data: { subscription_item: item },
										object_type: "subscription_item",
										object_id: item.id,
										api_version: ctx.context.version,
										request_id: ctx.context.requestId,
										idempotency_key: generateEventIdempotencyKey(
											EventsEnum.SUBSCRIPTION_ITEM_CREATED,
											item.id,
										),
									}),
									afterEvent: async ({ result: item, event }) => {
										await ctx.context.internalAdapter.createAuditLog({
											action: AuditAction.CREATE,
											actor_type: AuditActor.API,
											object_type: "subscription_item",
											object_id: item.id,
											changes: { after: item },
											api_version: event.api_version,
											ip_address: getAuditIpAddress(
												ctx.request,
												ctx.context.options,
											),
											user_agent:
												ctx.request?.headers.get("user-agent") ?? undefined,
											metadata: { request_id: ctx.context.requestId },
										});
										if (proration_behavior === "ALWAYS_INVOICE") {
											finalizedInvoices = await finalizeSubscriptionDrafts(
												ctx,
												subscription.id,
												SUBSCRIPTION_PRORATION_UPDATE_PURPOSE,
											);
										}
										await claimed.complete(item, 201);
									},
								},
							);

						await runPostCommitEffects(ctx, {
							event,
							scope: "subscription_item.create",
							task: async () => {
								if (
									proration_behavior === "ALWAYS_INVOICE" &&
									subscription.collection_method === "CHARGE_AUTOMATICALLY"
								) {
									await startSubscriptionProrationAutoCharge(
										ctx,
										subscription.id,
										new Set([SUBSCRIPTION_PRORATION_UPDATE_PURPOSE]),
									);
								}
								emitEvent(ctx.context, {
									type: "subscription_item.created",
									data: buildEventData({
										domain: "subscription_item",
										action: "created",
										resource: result,
										request: getSubscriptionItemRequestMeta(
											ctx,
											route,
											startedAt,
											201,
										),
										apiEvent: getSubscriptionItemApiEventMeta(event),
										related: {
											subscription: {
												id: subscription.id,
												status: subscription.status,
											},
											price: {
												id: price.id,
												billing_interval: price.billing_interval,
												billing_interval_count: price.billing_interval_count,
											},
										},
									}),
								});
							},
						});
						await runFinalizedInvoiceEffects(ctx.context, finalizedInvoices);

						try {
							await syncSubscriptionBenefits(ctx.context, {
								customerId: subscription.customer_id,
								subscriptionId: subscription.id,
							});
						} catch (error) {
							ctx.context.logger.error(
								error instanceof Error ? error : new Error(String(error)),
								{
									details: {
										operation: "benefit_sync_after_plan_change_failed",
										subscriptionId: subscription.id,
									},
								},
							);
						}

						return ctx.json(result, { status: 201 });
					},
				);
			} catch (error) {
				const refusal = idempotency ? await idempotency.fail(error) : error;
				emitSubscriptionItemFailure(ctx, {
					type: "subscription_item.create_failed",
					route,
					startedAt,
					error,
					input: ctx.body,
				});
				throw refusal;
			}
		},
	);

export const retrieveSubscriptionItem = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/subscription_items/:id",
		{
			method: "GET",
			operationId: "retrieveSubscriptionItem",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: subscriptionItemRetrieveSchema,
			metadata: {
				openapi: openapi({
					summary: "Retrieve a subscription item",
					tags: ["Subscription Items"],
					description: "Retrieve a subscription item by its ID.",
					responses: {
						"200": {
							description: "Subscription item retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										$ref: "#/components/schemas/SubscriptionItems",
									},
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
			const route = "/subscription_items/:id";

			try {
				const { id } = ctx.params;
				const item =
					await ctx.context.internalAdapter.findSubscriptionItemById(id);

				if (!item) {
					throw new ApiError(
						`No subscription item found with id: '${id}'`,
						"SUBSCRIPTION_ITEM_NOT_FOUND",
						404,
					);
				}

				emitEvent(ctx.context, {
					type: "subscription_item.retrieved",
					data: buildEventData({
						domain: "subscription_item",
						action: "retrieved",
						resource: item,
						request: getSubscriptionItemRequestMeta(ctx, route, startedAt, 200),
					}),
				});

				return ctx.json(item, { status: 200 });
			} catch (error) {
				emitSubscriptionItemFailure(ctx, {
					type: "subscription_item.retrieve_failed",
					route,
					startedAt,
					error,
					itemId: ctx.params.id,
				});
				throw error;
			}
		},
	);

class UnchangedSubscriptionItem extends Error {
	constructor(readonly item: SubscriptionItemsResponse) {
		super();
	}
}

export const updateSubscriptionItem = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/subscription_items/:id",
		{
			method: "PUT",
			operationId: "updateSubscriptionItem",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: subscriptionItemRetrieveSchema,
			body: subscriptionItemUpdateSchema,
			metadata: {
				$Infer: {
					body: {} as SubscriptionItemUpdateRequest,
				},
				openapi: openapi({
					summary: "Update a subscription item",
					tags: ["Subscription Items"],
					description:
						"Update an existing subscription item. Can modify the price, quantity, or metadata.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										price_id: publicIdOpenApi("price"),
										quantity: {
											type: "integer",
											minimum: 1,
										},
										metadata: {
											type: "object",
											additionalProperties: {
												oneOf: [{ type: "string" }, { type: "number" }],
											},
										},
										proration_behavior: {
											type: "string",
											enum: ["CREATE_PRORATIONS", "NONE", "ALWAYS_INVOICE"],
											description:
												"How to prorate a price or quantity change for the rest of the current period. CREATE_PRORATIONS defers the adjustment to the next renewal invoice. ALWAYS_INVOICE creates and finalizes a proration invoice at once when an additional charge is due. Omitted means CREATE_PRORATIONS when the price changes, and no proration when only the quantity or metadata changes.",
										},
									},
								},
							},
						},
					},
					responses: {
						"200": {
							description: "Subscription item updated successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										$ref: "#/components/schemas/SubscriptionItems",
									},
								},
							},
						},
						"400": {
							description:
								"Invalid request, a price that is inactive, not recurring or on a different interval, or a proration charge that is invalid or above the M-PESA limit",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"BILLING_THRESHOLDS_NOT_SUPPORTED",
											"INVOICE_TOTAL_NEGATIVE",
											"PAYMENT_AMOUNT_EXCEEDS_LIMIT",
											"PRICE_BILLING_INTERVAL_MISMATCH",
											"PRICE_NOT_ACTIVE",
											"PRODUCT_NOT_ACTIVE",
											"PRICE_NOT_RECURRING",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Resource not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PRICE_NOT_FOUND",
										"SUBSCRIPTION_ITEM_NOT_FOUND",
										"SUBSCRIPTION_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"The subscription is canceled, quantity is below the seats already assigned, another live subscription of the customer bills the price's meter, the new price bills an inactive meter, the new price is tiered or volume with no tier whose up_to is null, the subscription's current period has ended before its renewal, or another live item of the subscription is on the new price",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"METER_ALREADY_SUBSCRIBED",
										"METER_INACTIVE",
										"PRICE_TIERS_INCOMPLETE",
										"SEAT_QUANTITY_BELOW_ASSIGNED",
										"SUBSCRIPTION_ALREADY_CANCELED",
										"SUBSCRIPTION_ITEM_DUPLICATE_PRICE",
										"SUBSCRIPTION_NOT_ACTIVE",
										"SUBSCRIPTION_PERIOD_PENDING_RENEWAL",
										"SUBSCRIPTION_NOT_ACTIVE",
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
			const startedAt = realClock.now().getTime();
			const route = "/subscription_items/:id";
			const { id } = ctx.params;
			const { price_id, quantity, metadata, proration_behavior } = ctx.body;

			try {
				const existing =
					await ctx.context.internalAdapter.findSubscriptionItemById(id);

				if (!existing) {
					throw new ApiError(
						`No subscription item found with id: '${id}'`,
						"SUBSCRIPTION_ITEM_NOT_FOUND",
						404,
					);
				}

				const subscription =
					await ctx.context.internalAdapter.findSubscriptionById(
						existing.subscription_id,
					);

				if (!subscription) {
					throw new ApiError(
						`No subscription found with id: '${existing.subscription_id}'`,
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
						ensureSubscriptionModifiable(subscription);

						let nextPrice = null;
						if (price_id) {
							nextPrice = await ensureRecurringActivePrice(
								ctx,
								subscription,
								price_id,
							);
							ensureSubscriptionItemCadence(
								subscription,
								nextPrice,
								existing.id,
							);
						}
						const prorationBehavior =
							proration_behavior ??
							(nextPrice &&
							stripPrefix(nextPrice.id).toLowerCase() !==
								stripPrefix(existing.price_id).toLowerCase()
								? "CREATE_PRORATIONS"
								: undefined);

						const previousAttributes: Record<string, unknown> = {};
						if (price_id !== undefined) {
							previousAttributes.price_id = existing.price_id;
						}
						if (quantity !== undefined) {
							previousAttributes.quantity = existing.quantity;
						}
						if (metadata !== undefined) {
							previousAttributes.metadata = existing.metadata;
						}

						let finalizedInvoices: FinalizedInvoice[] = [];
						const { result, event } =
							await atomicStateChange<SubscriptionItemsResponse>(
								ctx.context.adapter,
								ctx.context.internalAdapter,
								{
									execute: async () => {
										await ctx.context.internalAdapter.lockSubscription(
											existing.subscription_id,
										);
										const current =
											await ctx.context.internalAdapter.findSubscriptionItemById(
												id,
											);
										if (
											current &&
											(price_id === undefined ||
												stripPrefix(price_id).toLowerCase() ===
													stripPrefix(current.price_id).toLowerCase()) &&
											(quantity === undefined ||
												quantity === current.quantity) &&
											(metadata === undefined ||
												isDeepStrictEqual(metadata, current.metadata))
										) {
											throw new UnchangedSubscriptionItem(current);
										}
										return ctx.context.internalAdapter.updateSubscriptionItem(
											id,
											{
												price_id,
												quantity,
												metadata,
												proration_behavior: prorationBehavior,
											},
										);
									},
									event: (item) => ({
										type: EventsEnum.SUBSCRIPTION_ITEM_UPDATED,
										data: {
											subscription_item: item,
											previous_attributes: previousAttributes,
										},
										object_type: "subscription_item",
										object_id: item.id,
										api_version: ctx.context.version,
										request_id: ctx.context.requestId,
										idempotency_key: generateEventIdempotencyKey(
											EventsEnum.SUBSCRIPTION_ITEM_UPDATED,
											item.id,
										),
									}),
									afterEvent: async ({ result: item, event }) => {
										await ctx.context.internalAdapter.createAuditLog({
											action: AuditAction.UPDATE,
											actor_type: AuditActor.API,
											object_type: "subscription_item",
											object_id: item.id,
											changes: {
												before: previousAttributes,
												after: item,
											},
											api_version: event.api_version,
											ip_address: getAuditIpAddress(
												ctx.request,
												ctx.context.options,
											),
											user_agent:
												ctx.request?.headers.get("user-agent") ?? undefined,
											metadata: { request_id: ctx.context.requestId },
										});
										if (proration_behavior === "ALWAYS_INVOICE") {
											finalizedInvoices = await finalizeSubscriptionDrafts(
												ctx,
												subscription.id,
												SUBSCRIPTION_PRORATION_UPDATE_PURPOSE,
											);
										}
									},
								},
							);

						await runPostCommitEffects(ctx, {
							event,
							scope: "subscription_item.update",
							task: async () => {
								if (
									proration_behavior === "ALWAYS_INVOICE" &&
									subscription.collection_method === "CHARGE_AUTOMATICALLY"
								) {
									await startSubscriptionProrationAutoCharge(
										ctx,
										subscription.id,
										new Set([SUBSCRIPTION_PRORATION_UPDATE_PURPOSE]),
									);
								}
								emitEvent(ctx.context, {
									type: "subscription_item.updated",
									data: buildEventData({
										domain: "subscription_item",
										action: "updated",
										resource: result,
										request: getSubscriptionItemRequestMeta(
											ctx,
											route,
											startedAt,
											200,
										),
										apiEvent: getSubscriptionItemApiEventMeta(event),
										details: {
											previousAttributes,
											nextPrice: nextPrice
												? {
														id: nextPrice.id,
														billing_interval: nextPrice.billing_interval,
														billing_interval_count:
															nextPrice.billing_interval_count,
													}
												: null,
										},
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
						await runFinalizedInvoiceEffects(ctx.context, finalizedInvoices);

						if (nextPrice) {
							try {
								await syncSubscriptionBenefits(ctx.context, {
									customerId: subscription.customer_id,
									subscriptionId: subscription.id,
								});
							} catch (error) {
								ctx.context.logger.error(
									error instanceof Error ? error : new Error(String(error)),
									{
										details: {
											operation: "benefit_sync_after_plan_change_failed",
											subscriptionId: subscription.id,
										},
									},
								);
							}
						}

						return ctx.json(result, { status: 200 });
					},
				);
			} catch (error) {
				if (error instanceof UnchangedSubscriptionItem) {
					if (proration_behavior === "ALWAYS_INVOICE") {
						const subscription =
							await ctx.context.internalAdapter.findSubscriptionById(
								error.item.subscription_id,
							);
						if (subscription?.collection_method === "CHARGE_AUTOMATICALLY") {
							await runWithClock(
								await resolveRowClock(
									ctx.context.internalAdapter,
									subscription.test_clock_id,
								),
								() =>
									runPostCommitEffects(ctx, {
										scope: "subscription_item.update",
										task: () =>
											startSubscriptionProrationAutoCharge(
												ctx,
												subscription.id,
												new Set([SUBSCRIPTION_PRORATION_UPDATE_PURPOSE]),
											),
									}),
							);
						}
					}
					return ctx.json(error.item, { status: 200 });
				}
				emitSubscriptionItemFailure(ctx, {
					type: "subscription_item.update_failed",
					route,
					startedAt,
					error,
					itemId: id,
					input: ctx.body,
				});
				throw error;
			}
		},
	);

export const deleteSubscriptionItem = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/subscription_items/:id",
		{
			method: "DELETE",
			operationId: "deleteSubscriptionItem",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.delete],
			params: subscriptionItemRetrieveSchema,
			query: subscriptionItemDeleteQuerySchema,
			metadata: {
				openapi: openapi({
					summary: "Delete a subscription item",
					tags: ["Subscription Items"],
					description:
						"Remove an item from a subscription. The subscription must have at least one remaining item after deletion. " +
						"proration_behavior CREATE_PRORATIONS or ALWAYS_INVOICE credits the unused time of the removed item; omitted means CREATE_PRORATIONS. " +
						"The subscription's next period invoice bills the removed item's metered or reported usage up to the removal.",
					parameters: [
						{
							name: "proration_behavior",
							in: "query",
							required: false,
							schema: {
								type: "string",
								enum: ["CREATE_PRORATIONS", "NONE", "ALWAYS_INVOICE"],
							},
							description:
								"How to credit the removed item's unused time. CREATE_PRORATIONS credits the next renewal invoice. ALWAYS_INVOICE credits the subscription's draft invoice and carries any rest to the next renewal invoice. Omitted means CREATE_PRORATIONS.",
						},
					],
					responses: {
						"200": {
							description: "Subscription item deleted successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											id: { type: "string" },
											object: {
												type: "string",
												enum: ["subscription_item"],
											},
											deleted: { type: "boolean", enum: [true] },
										},
										required: ["id", "object", "deleted"],
									},
								},
							},
						},
						"400": {
							description:
								"Invalid request, or the proration charge is invalid or above the M-PESA limit",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVOICE_TOTAL_NEGATIVE",
											"PAYMENT_AMOUNT_EXCEEDS_LIMIT",
										],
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
										"SUBSCRIPTION_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"Last item on the subscription, the item has usage, or the subscription is canceled or not active",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"LAST_ITEM",
										"SUBSCRIPTION_ALREADY_CANCELED",
										"SUBSCRIPTION_ITEM_HAS_USAGE",
										"SUBSCRIPTION_NOT_ACTIVE",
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
			const route = "/subscription_items/:id";

			try {
				const { id } = ctx.params;
				const existing =
					await ctx.context.internalAdapter.findSubscriptionItemById(id);

				if (!existing) {
					throw new ApiError(
						`No subscription item found with id: '${id}'`,
						"SUBSCRIPTION_ITEM_NOT_FOUND",
						404,
					);
				}

				const subscription =
					await ctx.context.internalAdapter.findSubscriptionById(
						existing.subscription_id,
					);

				if (!subscription) {
					throw new ApiError(
						`No subscription found with id: '${existing.subscription_id}'`,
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
						ensureSubscriptionModifiable(subscription);

						const { result, event } =
							await atomicStateChange<SubscriptionItemDeleteResponse>(
								ctx.context.adapter,
								ctx.context.internalAdapter,
								{
									execute: () =>
										ctx.context.internalAdapter.deleteSubscriptionItem(
											id,
											ctx.query?.proration_behavior ?? "CREATE_PRORATIONS",
										),
									event: () => ({
										type: EventsEnum.SUBSCRIPTION_ITEM_DELETED,
										data: {
											subscription_item: {
												id: existing.id,
												object: "subscription_item" as const,
												deleted: true as const,
											},
										},
										object_type: "subscription_item",
										object_id: id,
										api_version: ctx.context.version,
										request_id: ctx.context.requestId,
										idempotency_key: generateEventIdempotencyKey(
											EventsEnum.SUBSCRIPTION_ITEM_DELETED,
											id,
										),
									}),
									afterEvent: async ({ event }) => {
										await ctx.context.internalAdapter.createAuditLog({
											action: AuditAction.DELETE,
											actor_type: AuditActor.API,
											object_type: "subscription_item",
											object_id: id,
											changes: { before: existing },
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
							);

						await runPostCommitEffects(ctx, {
							event,
							scope: "subscription_item.delete",
							task: async () => {
								emitEvent(ctx.context, {
									type: "subscription_item.deleted",
									data: buildEventData({
										domain: "subscription_item",
										action: "deleted",
										resource: result,
										request: getSubscriptionItemRequestMeta(
											ctx,
											route,
											startedAt,
											200,
										),
										apiEvent: getSubscriptionItemApiEventMeta(event),
										details: {
											previous: existing,
										},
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

						try {
							await syncSubscriptionBenefits(ctx.context, {
								customerId: subscription.customer_id,
								subscriptionId: subscription.id,
							});
						} catch (error) {
							ctx.context.logger.error(
								error instanceof Error ? error : new Error(String(error)),
								{
									details: {
										operation: "benefit_sync_after_plan_change_failed",
										subscriptionId: subscription.id,
									},
								},
							);
						}

						return ctx.json(result, { status: 200 });
					},
				);
			} catch (error) {
				emitSubscriptionItemFailure(ctx, {
					type: "subscription_item.delete_failed",
					route,
					startedAt,
					error,
					itemId: ctx.params.id,
				});
				if (
					violatesConstraint(
						error,
						"usage_records_subscription_item_id_subscription_items_id_fk_1",
					) ||
					violatesConstraint(
						error,
						"usage_records_subscription_id_subscriptions_id_fk_0",
					)
				) {
					throw new ApiError(
						"Subscription item has recorded usage and cannot be deleted",
						"SUBSCRIPTION_ITEM_HAS_USAGE",
						409,
					);
				}
				throw error;
			}
		},
	);

export const listSubscriptionItems = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/subscription_items",
		{
			method: "GET",
			operationId: "listSubscriptionItems",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: subscriptionItemListSchema,
			metadata: {
				$Infer: {
					query: {} as SubscriptionItemListRequest,
				},
				openapi: openapi({
					summary: "List subscription items",
					tags: ["Subscription Items"],
					description:
						"List subscription items. Must filter by subscription_id.",
					parameters: [
						{
							name: "subscription_id",
							in: "query",
							required: true,
							schema: publicIdOpenApi("sub"),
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
							schema: publicIdOpenApi("si"),
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: publicIdOpenApi("si"),
							description: endingBeforeDescription,
						},
						{
							name: "price_id",
							in: "query",
							required: false,
							schema: publicIdOpenApi("price"),
						},
					],
					responses: {
						"200": {
							description: "A paginated list of subscription items",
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
													$ref: "#/components/schemas/SubscriptionItem",
												},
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
							description:
								"Invalid query parameter, or subscription_id is missing",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_CURSOR",
											"MISSING_SUBSCRIPTION_ID",
										],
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
			const route = "/subscription_items";
			const {
				subscription_id,
				price_id,
				limit,
				starting_after,
				ending_before,
			} = ctx.query;

			try {
				if (!subscription_id) {
					throw new ApiError(
						"subscription_id is required when listing subscription items",
						"MISSING_SUBSCRIPTION_ID",
						400,
					);
				}

				const items = await ctx.context.internalAdapter.listSubscriptionItems(
					limit,
					starting_after,
					ending_before,
					{ subscription_id, price_id },
				);

				emitEvent(ctx.context, {
					type: "subscription_item.listed",
					data: buildEventData({
						domain: "subscription_item",
						action: "listed",
						request: getSubscriptionItemRequestMeta(ctx, route, startedAt, 200),
						details: {
							filters: {
								subscription_id,
								price_id,
								limit,
								starting_after,
								ending_before,
							},
							summary: {
								count: items.data.length,
								hasMore: items.has_more,
							},
						},
					}),
				});

				return ctx.json(items, { status: 200 });
			} catch (error) {
				emitSubscriptionItemFailure(ctx, {
					type: "subscription_item.list_failed",
					route,
					startedAt,
					error,
					input: {
						subscription_id,
						price_id,
						limit,
						starting_after,
						ending_before,
					},
				});
				throw error;
			}
		},
	);
