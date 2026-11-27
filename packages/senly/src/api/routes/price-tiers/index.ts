import { isDeepStrictEqual } from "node:util";

import { ApiError } from "@senly/errors";
import { AuditAction, AuditActor, EventsEnum, Model } from "@senly/shared";
import * as z from "zod";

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
import { realClock } from "@/core/context/clock";
import type {
	PriceTierCreateRequest,
	PriceTierListRequest,
	PriceTierListResponse,
	PriceResponse,
	PriceTierResponse,
} from "@/core/schemas";
import {
	priceTierCreateRequestSchema,
	priceTierListRequestSchema,
	priceTierPriceRequestSchema,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { getAuditIpAddress } from "@/core/utils/request-ip";

import { createPaymentEndpoint } from "../..";

const priceTiersBodySchema = z.object({
	tiers: z
		.array(priceTierCreateRequestSchema)
		.min(1, "At least one tier is required")
		.max(50, "Maximum 50 tiers allowed"),
});

type PriceTiersBody = z.infer<typeof priceTiersBodySchema>;

const priceTierResponseOpenApiSchema: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		id: {
			type: "integer",
			description: "Auto-incrementing tier ID",
		},
		object: {
			type: "string",
			enum: ["price_tier"],
		},
		price_id: publicIdOpenApi("price", {
			description: "The price this tier belongs to",
		}),
		up_to: {
			type: "integer",
			nullable: true,
			description: "Upper bound for this tier, or null for the infinity tier",
		},
		unit_amount: {
			type: "integer",
			description: "Per-unit price in the smallest currency unit",
		},
		flat_amount: {
			type: "integer",
			description:
				"Fixed fee in the smallest currency unit for this tier. The first tier's fee is billed for a period with zero quantity or usage.",
		},
		currency_options: {
			type: "object",
			additionalProperties: {
				type: "object",
				properties: {
					unit_amount: { type: "integer" },
					flat_amount: { type: "integer" },
				},
				required: ["unit_amount", "flat_amount"],
			},
		},
		created_at: {
			type: "integer",
			description: "Unix timestamp",
		},
	},
	required: [
		"id",
		"object",
		"price_id",
		"up_to",
		"unit_amount",
		"flat_amount",
		"currency_options",
		"created_at",
	],
};

const priceTierListResponseOpenApiSchema: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		object: { type: "string", enum: ["list"] },
		data: {
			type: "array",
			items: priceTierResponseOpenApiSchema,
		},
		price_id: publicIdOpenApi("price"),
		has_more: {
			type: "boolean",
			description: "Whether there are more results beyond this page.",
		},
		url: {
			type: "string",
			description: "The URL for this list endpoint.",
		},
	},
	required: ["object", "data", "price_id", "has_more", "url"],
};

const priceTierDeleteResponseOpenApiSchema: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		price_id: publicIdOpenApi("price", {
			description: "The price whose tiers were deleted",
		}),
		object: {
			type: "string",
			enum: ["price_tier"],
		},
		deleted: {
			type: "boolean",
			enum: [true],
		},
	},
	required: ["price_id", "object", "deleted"],
};

type PriceTierRouteContext = {
	context: PaymentContext & { requestId?: string };
	request?: Request;
};

type PriceTierDeleteResponse = {
	price_id: string;
	object: "price_tier";
	deleted: true;
};

const getPriceTierRequestMeta = (
	ctx: PriceTierRouteContext,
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

const getPriceTierApiEventMeta = (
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

const emitPriceTierFailure = (
	ctx: PriceTierRouteContext,
	options: {
		type: string;
		route: string;
		startedAt: number;
		error: unknown;
		priceId?: string | null;
		input?: Record<string, unknown>;
	},
) => {
	const errorMeta = getErrorMeta(options.error);

	emitEvent(ctx.context, {
		type: options.type,
		data: buildEventData({
			domain: "price_tier",
			action: options.type.replace(/^price_tier\./, ""),
			outcome: "failed",
			resource: options.priceId ? { price_id: options.priceId } : null,
			request: getPriceTierRequestMeta(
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

function ensureTieredPrice(
	price: {
		id: string;
		pricing_model: string;
	} | null,
): asserts price is { id: string; pricing_model: Model.TIERED | Model.VOLUME } {
	if (!price) {
		throw new ApiError("Price not found", "PRICE_NOT_FOUND", 404);
	}

	if (
		price.pricing_model !== Model.TIERED &&
		price.pricing_model !== Model.VOLUME
	) {
		throw new ApiError(
			`Price tiers are only supported for TIERED and VOLUME pricing models. This price uses ${price.pricing_model}.`,
			"INVALID_PRICING_MODEL",
			400,
		);
	}
}

const buildPriceTiersResult = (
	priceId: string,
	tiers: PriceTierResponse[],
): PriceTierListResponse => {
	return {
		object: "list",
		data: tiers,
		price_id: priceId,
		has_more: false,
	};
};

type CreatePriceTiersAtomicResult = {
	response: PriceTierListResponse;
	previousTiers: PriceTierResponse[];
	price: PriceResponse;
};

type ReplacePriceTiersAtomicResult = {
	response: PriceTierListResponse;
	previousTiers: PriceTierResponse[];
	price: PriceResponse;
};

type DeletePriceTiersAtomicResult = {
	response: PriceTierDeleteResponse;
	previousTiers: PriceTierResponse[];
	price: PriceResponse;
};

class UnchangedPriceTiers extends Error {
	readonly tiers: PriceTierResponse[];

	constructor(tiers: PriceTierResponse[]) {
		super();
		this.tiers = tiers;
	}
}

export const validateTierOrder = (tiers: PriceTierCreateRequest[]): void => {
	if (tiers.length === 0) {
		throw new ApiError("At least one tier is required", "INVALID_TIERS", 400);
	}

	const nullTiers = tiers.filter((tier) => tier.up_to === null);
	if (nullTiers.length === 0) {
		throw new ApiError(
			"The last tier must have up_to as null to represent the final/infinity tier",
			"MISSING_INFINITY_TIER",
			400,
		);
	}
	if (nullTiers.length > 1) {
		throw new ApiError(
			"Only one tier can have up_to as null (the infinity/final tier)",
			"MULTIPLE_INFINITY_TIERS",
			400,
		);
	}

	const lastTier = tiers[tiers.length - 1];
	if (!lastTier || lastTier.up_to !== null) {
		throw new ApiError(
			"The last tier must have up_to as null (infinity tier). Reorder your tiers so the null tier is last.",
			"INVALID_TIER_ORDER",
			400,
		);
	}

	const finiteTiers = tiers.slice(0, -1);
	for (let index = 0; index < finiteTiers.length; index++) {
		const tier = finiteTiers[index];

		if (!tier) {
			continue;
		}

		if (tier.up_to === null || tier.up_to === undefined) {
			throw new ApiError(
				`Tier at index ${index} has up_to as null but is not the last tier`,
				"INVALID_TIER_ORDER",
				400,
			);
		}

		if (tier.up_to <= 0) {
			throw new ApiError(
				`Tier at index ${index} has up_to ${tier.up_to} which must be a positive integer`,
				"INVALID_TIER_VALUE",
				400,
			);
		}

		if (tier.unit_amount < 0 || tier.flat_amount < 0) {
			throw new ApiError(
				`Tier at index ${index} has a negative amount`,
				"INVALID_TIER_VALUE",
				400,
			);
		}

		const previousTier = finiteTiers[index - 1];
		if (
			index > 0 &&
			previousTier &&
			previousTier.up_to !== null &&
			tier.up_to <= previousTier.up_to
		) {
			throw new ApiError(
				`Tiers must be in strictly ascending order by up_to. Tier at index ${index} (up_to: ${tier.up_to}) is not greater than tier at index ${index - 1} (up_to: ${previousTier.up_to}).`,
				"INVALID_TIER_ORDER",
				400,
			);
		}
	}

	if (lastTier.unit_amount < 0 || lastTier.flat_amount < 0) {
		throw new ApiError(
			"The infinity tier has a negative amount",
			"INVALID_TIER_VALUE",
			400,
		);
	}
};

export const createPriceTiers = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/prices/:price_id/tiers",
		{
			method: "POST",
			operationId: "createPriceTiers",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			params: priceTierPriceRequestSchema,
			body: priceTiersBodySchema,
			metadata: {
				$Infer: {
					body: {} as PriceTiersBody,
				},
				openapi: openapi({
					summary: "Create price tiers",
					tags: ["Price Tiers"],
					description:
						"Create price tiers for a TIERED or VOLUME pricing model price. " +
						"Tiers must be provided in ascending order by up_to, with exactly one tier having up_to as null and that tier must be last. " +
						"Fails if tiers already exist; use PUT to replace existing tiers.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["tiers"],
									properties: {
										tiers: {
											type: "array",
											minItems: 1,
											maxItems: 50,
											items: {
												type: "object",
												required: ["up_to", "unit_amount"],
												properties: {
													up_to: {
														type: "integer",
														nullable: true,
														maximum: 2147483647,
													},
													unit_amount: {
														type: "integer",
														minimum: 0,
													},
													flat_amount: {
														type: "integer",
														minimum: 0,
														default: 0,
													},
													currency_options: {
														type: "object",
														additionalProperties: {
															type: "object",
															required: ["unit_amount"],
															properties: {
																unit_amount: {
																	type: "integer",
																	minimum: 0,
																},
																flat_amount: {
																	type: "integer",
																	minimum: 0,
																	default: 0,
																},
															},
														},
													},
												},
											},
										},
									},
								},
							},
						},
					},
					responses: {
						"201": {
							description: "Price tiers created successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: priceTierListResponseOpenApiSchema,
								},
							},
						},
						"400": {
							description: "Invalid request or tier configuration",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"INVALID_PRICING_MODEL",
											"INVALID_TIER_ORDER",
											"INVALID_TIER_VALUE",
											"INVALID_TIERS",
											"MISSING_INFINITY_TIER",
											"MULTIPLE_INFINITY_TIERS",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Price not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PRICE_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"Price tiers already exist, or a subscription that has not ended uses the price",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PRICE_HAS_ACTIVE_SUBSCRIPTIONS",
										"TIERS_ALREADY_EXIST",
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
			const route = "/prices/:price_id/tiers";
			const { price_id } = ctx.params;
			const { tiers } = ctx.body;

			try {
				const price = await ctx.context.internalAdapter.findPriceById(price_id);
				ensureTieredPrice(price);

				validateTierOrder(tiers);

				const { result, event } =
					await atomicStateChange<CreatePriceTiersAtomicResult>(
						ctx.context.adapter,
						ctx.context.internalAdapter,
						{
							execute: async () => {
								await ctx.context.internalAdapter.lockPriceTiersForChange(
									price_id,
								);
								const existing =
									await ctx.context.internalAdapter.findPriceTiersByPrice(
										price_id,
									);
								if (existing.data.length > 0) {
									throw new ApiError(
										"Price tiers already exist for this price. Use PUT /prices/:price_id/tiers to replace all tiers, or DELETE them first.",
										"TIERS_ALREADY_EXIST",
										409,
									);
								}

								const created =
									await ctx.context.internalAdapter.createPriceTiers(
										price_id,
										tiers,
									);
								return {
									response: buildPriceTiersResult(price_id, created),
									previousTiers: existing.data,
									price:
										(await ctx.context.internalAdapter.findPriceById(price_id, {
											includeArchived: true,
										})) ?? price,
								};
							},
							event: ({ response, previousTiers, price }) => ({
								type: EventsEnum.PRICE_UPDATED,
								data: {
									price,
									previous_attributes: { tiers: previousTiers },
									current_attributes: { tiers: response.data },
								},
								object_type: "price",
								object_id: price_id,
								api_version: ctx.context.version,
								request_id: ctx.context.requestId,
								idempotency_key: generateEventIdempotencyKey(
									EventsEnum.PRICE_UPDATED,
									price_id,
								),
							}),
							afterEvent: async ({ result, event }) => {
								await ctx.context.internalAdapter.createAuditLog({
									action: AuditAction.CREATE,
									actor_type: AuditActor.API,
									object_type: "price_tier",
									object_id: price_id,
									changes: {
										before: { tiers: result.previousTiers },
										after: { tiers: result.response.data },
									},
									api_version: event.api_version,
									ip_address: getAuditIpAddress(
										ctx.request,
										ctx.context.options,
									),
									user_agent:
										ctx.request?.headers.get("user-agent") ?? undefined,
									metadata: {
										request_id: ctx.context.requestId,
									},
								});
							},
						},
					);

				await runPostCommitEffects(ctx, {
					event,
					scope: "price_tier.create",
					task: async () => {
						emitEvent(ctx.context, {
							type: "price_tier.created",
							data: buildEventData({
								domain: "price_tier",
								action: "created",
								resource: result.response,
								request: getPriceTierRequestMeta(ctx, route, startedAt, 201),
								apiEvent: getPriceTierApiEventMeta(event),
								related: {
									price: {
										id: price.id,
										pricing_model: price.pricing_model,
									},
								},
								details: {
									previousCount: result.previousTiers.length,
									createdCount: result.response.data.length,
								},
							}),
						});
					},
				});

				return ctx.json(result.response, { status: 201 });
			} catch (error) {
				emitPriceTierFailure(ctx, {
					type: "price_tier.create_failed",
					route,
					startedAt,
					error,
					priceId: price_id,
					input: { tiers },
				});
				throw error;
			}
		},
	);

export const replacePriceTiers = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/prices/:price_id/tiers",
		{
			method: "PUT",
			operationId: "replacePriceTiers",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: priceTierPriceRequestSchema,
			body: priceTiersBodySchema,
			metadata: {
				$Infer: {
					body: {} as PriceTiersBody,
				},
				openapi: openapi({
					summary: "Replace price tiers",
					tags: ["Price Tiers"],
					description:
						"Replace all price tiers for a TIERED or VOLUME pricing model price. " +
						"This atomically deletes all existing tiers and creates the new set. " +
						"Tiers must be provided in ascending order by up_to, with exactly one tier having up_to as null and that tier must be last.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["tiers"],
									properties: {
										tiers: {
											type: "array",
											minItems: 1,
											maxItems: 50,
											items: {
												type: "object",
												required: ["up_to", "unit_amount"],
												properties: {
													up_to: {
														type: "integer",
														nullable: true,
														maximum: 2147483647,
													},
													unit_amount: {
														type: "integer",
														minimum: 0,
													},
													flat_amount: {
														type: "integer",
														minimum: 0,
														default: 0,
													},
													currency_options: {
														type: "object",
														additionalProperties: {
															type: "object",
															required: ["unit_amount"],
															properties: {
																unit_amount: {
																	type: "integer",
																	minimum: 0,
																},
																flat_amount: {
																	type: "integer",
																	minimum: 0,
																	default: 0,
																},
															},
														},
													},
												},
											},
										},
									},
								},
							},
						},
					},
					responses: {
						"200": {
							description: "Price tiers replaced successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: priceTierListResponseOpenApiSchema,
								},
							},
						},
						"400": {
							description: "Invalid request or tier configuration",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"INVALID_PRICING_MODEL",
											"INVALID_TIER_ORDER",
											"INVALID_TIER_VALUE",
											"INVALID_TIERS",
											"MISSING_INFINITY_TIER",
											"MULTIPLE_INFINITY_TIERS",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Price not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PRICE_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description: "A subscription that has not ended uses the price",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PRICE_HAS_ACTIVE_SUBSCRIPTIONS",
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
			const route = "/prices/:price_id/tiers";
			const { price_id } = ctx.params;
			const { tiers } = ctx.body;

			try {
				const price = await ctx.context.internalAdapter.findPriceById(price_id);
				ensureTieredPrice(price);

				validateTierOrder(tiers);

				const { result, event } =
					await atomicStateChange<ReplacePriceTiersAtomicResult>(
						ctx.context.adapter,
						ctx.context.internalAdapter,
						{
							execute: async () => {
								await ctx.context.internalAdapter.lockPriceTiersForChange(
									price_id,
								);
								const previousTiers =
									await ctx.context.internalAdapter.findPriceTiersByPrice(
										price_id,
									);
								if (
									previousTiers.data.length === tiers.length &&
									tiers.every((tier, index) => {
										const stored = previousTiers.data[index];
										return (
											stored !== undefined &&
											stored.up_to === tier.up_to &&
											stored.unit_amount === tier.unit_amount &&
											stored.flat_amount === tier.flat_amount &&
											isDeepStrictEqual(
												stored.currency_options ?? {},
												tier.currency_options ?? {},
											)
										);
									})
								) {
									throw new UnchangedPriceTiers(previousTiers.data);
								}
								const created =
									await ctx.context.internalAdapter.replacePriceTiers(
										price_id,
										tiers,
									);
								return {
									response: buildPriceTiersResult(price_id, created),
									previousTiers: previousTiers.data,
									price:
										(await ctx.context.internalAdapter.findPriceById(price_id, {
											includeArchived: true,
										})) ?? price,
								};
							},
							event: ({ response, previousTiers, price }) => ({
								type: EventsEnum.PRICE_UPDATED,
								data: {
									price,
									previous_attributes: { tiers: previousTiers },
									current_attributes: { tiers: response.data },
								},
								object_type: "price",
								object_id: price_id,
								api_version: ctx.context.version,
								request_id: ctx.context.requestId,
								idempotency_key: generateEventIdempotencyKey(
									EventsEnum.PRICE_UPDATED,
									price_id,
								),
							}),
							afterEvent: async ({ result, event }) => {
								await ctx.context.internalAdapter.createAuditLog({
									action: AuditAction.UPDATE,
									actor_type: AuditActor.API,
									object_type: "price_tier",
									object_id: price_id,
									changes: {
										before: { tiers: result.previousTiers },
										after: { tiers: result.response.data },
									},
									api_version: event.api_version,
									ip_address: getAuditIpAddress(
										ctx.request,
										ctx.context.options,
									),
									user_agent:
										ctx.request?.headers.get("user-agent") ?? undefined,
									metadata: {
										request_id: ctx.context.requestId,
									},
								});
							},
						},
					);

				await runPostCommitEffects(ctx, {
					event,
					scope: "price_tier.replace",
					task: async () => {
						emitEvent(ctx.context, {
							type: "price_tier.replaced",
							data: buildEventData({
								domain: "price_tier",
								action: "replaced",
								resource: result.response,
								request: getPriceTierRequestMeta(ctx, route, startedAt, 200),
								apiEvent: getPriceTierApiEventMeta(event),
								related: {
									price: {
										id: price.id,
										pricing_model: price.pricing_model,
									},
								},
								details: {
									previousCount: result.previousTiers.length,
									newCount: result.response.data.length,
								},
							}),
						});
					},
				});

				return ctx.json(result.response, { status: 200 });
			} catch (error) {
				if (error instanceof UnchangedPriceTiers) {
					return ctx.json(buildPriceTiersResult(price_id, error.tiers), {
						status: 200,
					});
				}
				emitPriceTierFailure(ctx, {
					type: "price_tier.replace_failed",
					route,
					startedAt,
					error,
					priceId: price_id,
					input: { tiers },
				});
				throw error;
			}
		},
	);

export const listPriceTiers = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/prices/:price_id/tiers",
		{
			method: "GET",
			operationId: "listPriceTiers",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: priceTierPriceRequestSchema,
			query: priceTierListRequestSchema,
			metadata: {
				$Infer: { query: {} as PriceTierListRequest },
				openapi: openapi({
					summary: "List price tiers",
					tags: ["Price Tiers"],
					description:
						"List the tiers of a TIERED or VOLUME pricing model price in ascending up_to order, with the infinity tier last.",
					parameters: [
						{
							name: "limit",
							in: "query",
							required: false,
							schema: {
								type: "integer",
								minimum: 1,
								maximum: 100,
								default: 10,
							},
							description: "Number of tiers to return (1-100)",
						},
						{
							name: "starting_after",
							in: "query",
							required: false,
							schema: { type: "integer", minimum: 1 },
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: { type: "integer", minimum: 1 },
							description: endingBeforeDescription,
						},
					],
					responses: {
						"200": {
							description: "Price tiers retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: priceTierListResponseOpenApiSchema,
								},
							},
						},
						"400": {
							description:
								"Invalid path or query parameter, or the price is not tiered",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_CURSOR",
											"INVALID_PRICING_MODEL",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Price not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PRICE_NOT_FOUND",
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
			const route = "/prices/:price_id/tiers";
			const { price_id } = ctx.params;

			try {
				const price = await ctx.context.internalAdapter.findPriceById(price_id);
				ensureTieredPrice(price);

				const { limit, starting_after, ending_before } = ctx.query;
				const result = await ctx.context.internalAdapter.listPriceTiers(
					price_id,
					limit,
					starting_after,
					ending_before,
				);

				emitEvent(ctx.context, {
					type: "price_tier.listed",
					data: buildEventData({
						domain: "price_tier",
						action: "listed",
						resource: result,
						request: getPriceTierRequestMeta(ctx, route, startedAt, 200),
						related: {
							price: {
								id: price.id,
								pricing_model: price.pricing_model,
							},
						},
						details: {
							count: result.data.length,
						},
					}),
				});

				return ctx.json(result, { status: 200 });
			} catch (error) {
				emitPriceTierFailure(ctx, {
					type: "price_tier.list_failed",
					route,
					startedAt,
					error,
					priceId: price_id,
				});
				throw error;
			}
		},
	);

export const deletePriceTiers = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/prices/:price_id/tiers",
		{
			method: "DELETE",
			operationId: "deletePriceTiers",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.delete],
			params: priceTierPriceRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Delete price tiers",
					tags: ["Price Tiers"],
					description:
						"Delete all price tiers for a TIERED or VOLUME pricing model price.",
					responses: {
						"200": {
							description: "Price tiers deleted successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: priceTierDeleteResponseOpenApiSchema,
								},
							},
						},
						"400": {
							description: "Invalid path parameter, or the price is not tiered",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR", "INVALID_PRICING_MODEL"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Price not found or no tiers exist",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"NO_TIERS_FOUND",
										"PRICE_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description: "A subscription that has not ended uses the price",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PRICE_HAS_ACTIVE_SUBSCRIPTIONS",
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
			const route = "/prices/:price_id/tiers";
			const { price_id } = ctx.params;

			try {
				const price = await ctx.context.internalAdapter.findPriceById(price_id);
				ensureTieredPrice(price);

				const { result, event } =
					await atomicStateChange<DeletePriceTiersAtomicResult>(
						ctx.context.adapter,
						ctx.context.internalAdapter,
						{
							execute: async () => {
								await ctx.context.internalAdapter.lockPriceTiersForChange(
									price_id,
								);
								const previousTiers =
									await ctx.context.internalAdapter.findPriceTiersByPrice(
										price_id,
									);

								if (previousTiers.data.length === 0) {
									throw new ApiError(
										`No price tiers found for price ${price_id}`,
										"NO_TIERS_FOUND",
										404,
									);
								}

								await ctx.context.internalAdapter.deletePriceTiersByPrice(
									price_id,
								);
								return {
									response: {
										price_id,
										object: "price_tier",
										deleted: true,
									},
									previousTiers: previousTiers.data,
									price:
										(await ctx.context.internalAdapter.findPriceById(price_id, {
											includeArchived: true,
										})) ?? price,
								};
							},
							event: ({ previousTiers, price }) => ({
								type: EventsEnum.PRICE_UPDATED,
								data: {
									price,
									previous_attributes: { tiers: previousTiers },
									current_attributes: { tiers: [] },
								},
								object_type: "price",
								object_id: price_id,
								api_version: ctx.context.version,
								request_id: ctx.context.requestId,
								idempotency_key: generateEventIdempotencyKey(
									EventsEnum.PRICE_UPDATED,
									price_id,
								),
							}),
							afterEvent: async ({ result, event }) => {
								await ctx.context.internalAdapter.createAuditLog({
									action: AuditAction.DELETE,
									actor_type: AuditActor.API,
									object_type: "price_tier",
									object_id: price_id,
									changes: {
										before: { tiers: result.previousTiers },
									},
									api_version: event.api_version,
									ip_address: getAuditIpAddress(
										ctx.request,
										ctx.context.options,
									),
									user_agent:
										ctx.request?.headers.get("user-agent") ?? undefined,
									metadata: {
										request_id: ctx.context.requestId,
									},
								});
							},
						},
					);

				await runPostCommitEffects(ctx, {
					event,
					scope: "price_tier.delete",
					task: async () => {
						emitEvent(ctx.context, {
							type: "price_tier.deleted",
							data: buildEventData({
								domain: "price_tier",
								action: "deleted",
								resource: result.response,
								request: getPriceTierRequestMeta(ctx, route, startedAt, 200),
								apiEvent: getPriceTierApiEventMeta(event),
								related: {
									price: {
										id: price.id,
										pricing_model: price.pricing_model,
									},
								},
								details: {
									deletedCount: result.previousTiers.length,
								},
							}),
						});
					},
				});

				return ctx.json(result.response, { status: 200 });
			} catch (error) {
				emitPriceTierFailure(ctx, {
					type: "price_tier.delete_failed",
					route,
					startedAt,
					error,
					priceId: price_id,
				});
				throw error;
			}
		},
	);
