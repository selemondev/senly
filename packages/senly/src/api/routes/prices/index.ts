import { isDeepStrictEqual } from "node:util";

import { ApiError } from "@senly/errors";
import {
	AuditAction,
	AuditActor,
	Currency,
	EventsEnum,
	Model,
	Price,
	TaxBehavior,
	TransformQuantityRound,
	UsageAggregation,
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
import { refuseAmountOffStep } from "@/core/payments/money-scale";
import type { PaymentMethodRouter } from "@/core/payments/payment-method-router";
import type {
	PriceCreateRequest,
	PriceDeleteResponse,
	PriceListRequest,
	PriceResponse,
	PriceUpdateRequest,
} from "@/core/schemas";
import {
	priceCreateSchema,
	priceListSchema,
	priceRetrieveSchema,
	priceUpdateSchema,
	PUBLISHED_CURRENCIES,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { getAuditIpAddress } from "@/core/utils/request-ip";

import { createPaymentEndpoint } from "../..";

const priceCurrencyEnum = Object.values(Currency) as [string, ...string[]];
const priceTypeEnum = Object.values(Price) as [string, ...string[]];
const priceModelEnum = Object.values(Model) as [string, ...string[]];
const usageAggregationEnum = Object.values(UsageAggregation) as [
	string,
	...string[],
];
const transformQuantityRoundEnum = Object.values(TransformQuantityRound) as [
	string,
	...string[],
];
const taxBehaviorEnum = Object.values(TaxBehavior);

const toPriceCurrency = (value: string | undefined): Currency | undefined =>
	value && priceCurrencyEnum.includes(value) ? (value as Currency) : undefined;

const toPriceType = (value: string | undefined): Price | undefined =>
	value && priceTypeEnum.includes(value) ? (value as Price) : undefined;

const toPriceModel = (value: string | undefined): Model | undefined =>
	value && priceModelEnum.includes(value) ? (value as Model) : undefined;

const refuseUnchargeablePriceAmounts = (
	router: Pick<PaymentMethodRouter, "amountRules">,
	price: {
		type: string;
		currency: string;
		unit_amount?: number | null;
		currency_options?: PriceCreateRequest["currency_options"];
	},
): void => {
	if (price.type !== Price.ONE_TIME) return;
	const amounts: [string, string, number | null | undefined][] = [
		["unit_amount", price.currency, price.unit_amount],
		...Object.entries(price.currency_options ?? {}).map(
			([currency, option]): [string, string, number | null | undefined] => [
				`currency_options.${currency}.unit_amount`,
				currency,
				option?.unit_amount,
			],
		),
	];
	for (const [param, currency, amount] of amounts) {
		if (amount === null || amount === undefined) continue;
		refuseAmountOffStep(
			amount,
			currency,
			router.amountRules(currency),
			param,
			param,
		);
	}
};

const priceResponseOpenApiSchema: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		id: publicIdOpenApi("price"),
		object: { type: "string", enum: ["price"] },
		product_id: publicIdOpenApi("prod"),
		meter_id: { type: "string", nullable: true },
		unit_amount: { type: "integer", nullable: true },
		currency: { type: "string", enum: priceCurrencyEnum },
		currency_options: {
			type: "object",
			additionalProperties: {
				type: "object",
				properties: {
					unit_amount: { type: "integer", nullable: true },
					billing_thresholds: {
						type: "object",
						nullable: true,
						required: ["amount_gte"],
						properties: {
							amount_gte: { type: "integer", minimum: 1 },
						},
					},
				},
				required: ["unit_amount"],
			},
		},
		type: { type: "string", enum: priceTypeEnum },
		pricing_model: {
			type: "string",
			enum: priceModelEnum,
		},
		billing_interval: {
			type: "string",
			enum: ["DAY", "WEEK", "MONTH", "YEAR"],
			nullable: true,
		},
		billing_interval_count: { type: "integer", nullable: true },
		trial_period_days: { type: "integer", nullable: true },
		usage_aggregation: {
			type: "string",
			enum: usageAggregationEnum,
			nullable: true,
		},
		transform_quantity: {
			type: "object",
			properties: {
				divide_by: { type: "number", nullable: true },
				round: {
					type: "string",
					enum: transformQuantityRoundEnum,
					nullable: true,
				},
			},
			required: ["divide_by", "round"],
		},
		active: { type: "boolean" },
		tax_behavior: { type: "string", enum: taxBehaviorEnum },
		archived_at: { type: "integer", nullable: true },
		metadata: {
			type: "object",
			additionalProperties: {
				oneOf: [{ type: "string" }, { type: "number" }],
			},
		},
		created_at: { type: "integer" },
		updated_at: { type: "integer", nullable: true },
	},
	required: [
		"id",
		"object",
		"product_id",
		"meter_id",
		"unit_amount",
		"currency",
		"currency_options",
		"type",
		"pricing_model",
		"billing_interval",
		"billing_interval_count",
		"trial_period_days",
		"usage_aggregation",
		"transform_quantity",
		"tax_behavior",
		"active",
		"archived_at",
		"metadata",
		"created_at",
		"updated_at",
	],
};

const priceListResponseOpenApiSchema: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		object: { type: "string", enum: ["list"] },
		data: {
			type: "array",
			items: priceResponseOpenApiSchema,
		},
		has_more: { type: "boolean" },
		url: { type: "string" },
	},
	required: ["object", "data", "has_more", "url"],
};

const priceDeleteResponseOpenApiSchema: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		id: publicIdOpenApi("price"),
		object: { type: "string", enum: ["price"] },
		deleted: { type: "boolean", enum: [true] },
	},
	required: ["id", "object", "deleted"],
};

type PriceRouteContext = {
	context: PaymentContext & { requestId?: string };
	request?: Request;
};

const getPriceRequestMeta = (
	ctx: PriceRouteContext,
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

const getPriceApiEventMeta = (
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

const emitPriceFailure = (
	ctx: PriceRouteContext,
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
			domain: "price",
			action: options.type.replace(/^price\./, ""),
			outcome: "failed",
			resource: options.priceId ? { id: options.priceId } : null,
			request: getPriceRequestMeta(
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

export const createPrice = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/prices",
		{
			method: "POST",
			operationId: "createPrice",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: priceCreateSchema,
			metadata: {
				$Infer: {
					body: {} as PriceCreateRequest,
				},
				openapi: openapi({
					summary: "Create a price",
					tags: ["Prices"],
					description:
						"Create a new price for a product. Prices define how much and how often to charge.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										product_id: publicIdOpenApi("prod"),
										meter_id: {
											type: "string",
											description: "Meter ID required for METERED prices",
										},
										unit_amount: {
											type: "integer",
											minimum: 0,
										},
										currency: {
											type: "string",
											enum: [...PUBLISHED_CURRENCIES],
										},
										currency_options: {
											type: "object",
											additionalProperties: {
												type: "object",
												properties: {
													unit_amount: {
														type: "integer",
														minimum: 0,
														nullable: true,
													},
													billing_thresholds: {
														type: "object",
														nullable: true,
														required: ["amount_gte"],
														properties: {
															amount_gte: {
																type: "integer",
																minimum: 1,
															},
														},
													},
												},
											},
										},
										type: {
											type: "string",
											enum: priceTypeEnum,
											default: Price.ONE_TIME,
										},
										pricing_model: {
											type: "string",
											enum: priceModelEnum,
											default: Model.FLAT,
										},
										billing_interval: {
											type: "string",
											enum: ["DAY", "WEEK", "MONTH", "YEAR"],
										},
										billing_interval_count: {
											type: "integer",
											minimum: 1,
											maximum: 2147483647,
										},
										trial_period_days: {
											type: "integer",
											minimum: 0,
											maximum: 2147483647,
										},
										usage_aggregation: {
											type: "string",
											enum: usageAggregationEnum,
										},
										active: { type: "boolean", default: true },
										transform_quantity: {
											type: "object",
											properties: {
												divide_by: {
													type: "integer",
													minimum: 1,
													maximum: 2147483647,
												},
												round: {
													type: "string",
													enum: transformQuantityRoundEnum,
													default: TransformQuantityRound.UP,
												},
											},
											required: ["divide_by"],
										},
										billing_thresholds: {
											type: "object",
											required: ["amount_gte"],
											properties: {
												amount_gte: {
													type: "integer",
													minimum: 1,
												},
											},
											description:
												"Finalizes an interim invoice for a subscription on this METERED price when the unbilled usage amount in the current period reaches amount_gte.",
										},
										tax_behavior: {
											type: "string",
											enum: taxBehaviorEnum,
											default: TaxBehavior.EXCLUSIVE,
											description:
												"exclusive adds the product's VAT on top of unit_amount; inclusive takes the VAT out of unit_amount, so the customer pays unit_amount.",
										},
										metadata: {
											type: "object",
											additionalProperties: {
												oneOf: [{ type: "string" }, { type: "number" }],
											},
										},
									},
									required: ["product_id", "currency"],
								},
							},
						},
					},
					responses: {
						"201": {
							description: "Price created successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: priceResponseOpenApiSchema,
								},
							},
						},
						"400": {
							description:
								"Invalid request body, inactive product, or a usage aggregation without a meter",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"PRODUCT_NOT_ACTIVE",
											"USAGE_AGGREGATION_NEEDS_METER",
											"BILLING_THRESHOLDS_NOT_SUPPORTED",
											"INVALID_AMOUNT",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Product not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PRODUCT_NOT_FOUND",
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
			const route = "/prices";
			const {
				product_id,
				meter_id,
				unit_amount,
				currency,
				currency_options,
				type,
				pricing_model,
				billing_interval,
				billing_interval_count,
				trial_period_days,
				usage_aggregation,
				active,
				transform_quantity,
				billing_thresholds,
				tax_behavior,
				metadata,
			} = ctx.body;

			try {
				const product =
					await ctx.context.internalAdapter.findProductById(product_id);

				if (!product) {
					throw new ApiError(
						`No product found with id: '${product_id}'`,
						"PRODUCT_NOT_FOUND",
						404,
					);
				}

				if (!product.active) {
					throw new ApiError(
						`Product '${product_id}' is not active`,
						"PRODUCT_NOT_ACTIVE",
						400,
					);
				}

				refuseUnchargeablePriceAmounts(ctx.context.paymentRegistry.router(), {
					type,
					currency,
					unit_amount,
					currency_options,
				});

				const { result, event } = await atomicStateChange<PriceResponse>(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						execute: () =>
							ctx.context.internalAdapter.createPrice({
								product_id,
								meter_id,
								unit_amount,
								currency,
								currency_options,
								type,
								pricing_model,
								billing_interval,
								billing_interval_count,
								trial_period_days,
								usage_aggregation,
								active,
								transform_quantity,
								billing_thresholds,
								tax_behavior,
								metadata,
							}),
						event: (price) => ({
							type: EventsEnum.PRICE_CREATED,
							data: { price },
							object_type: "price",
							object_id: price.id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.PRICE_CREATED,
								price.id,
							),
						}),
						afterEvent: async ({ result: price, event }) => {
							await ctx.context.internalAdapter.createAuditLog({
								action: AuditAction.CREATE,
								actor_type: AuditActor.API,
								object_type: "price",
								object_id: price.id,
								changes: { after: price },
								api_version: event.api_version,
								ip_address: getAuditIpAddress(ctx.request, ctx.context.options),
								user_agent: ctx.request?.headers.get("user-agent") ?? undefined,
								metadata: { request_id: ctx.context.requestId },
							});
						},
					},
				);

				await runPostCommitEffects(ctx, {
					event,
					scope: "price.create",
					task: async () => {
						emitEvent(ctx.context, {
							type: "price.created",
							data: buildEventData({
								domain: "price",
								action: "created",
								resource: result,
								request: getPriceRequestMeta(ctx, route, startedAt, 201),
								apiEvent: getPriceApiEventMeta(event),
								related: {
									product: {
										id: product.id,
										name: product.name,
									},
								},
							}),
						});
					},
				});

				return ctx.json(result, { status: 201 });
			} catch (error) {
				emitPriceFailure(ctx, {
					type: "price.create_failed",
					route,
					startedAt,
					error,
					input: ctx.body,
				});
				throw error;
			}
		},
	);

export const retrievePrice = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/prices/:id",
		{
			method: "GET",
			operationId: "retrievePrice",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: priceRetrieveSchema,
			metadata: {
				$Infer: {
					body: {},
				},
				openapi: openapi({
					summary: "Retrieve a price",
					tags: ["Prices"],
					description: "Retrieve a price by its ID.",
					responses: {
						"200": {
							description: "Price retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: priceResponseOpenApiSchema,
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
			const route = "/prices/:id";

			try {
				const { id } = ctx.params;
				const price = await ctx.context.internalAdapter.findPriceById(id);

				if (!price) {
					throw new ApiError(
						`No price found with id: '${id}'`,
						"PRICE_NOT_FOUND",
						404,
					);
				}

				emitEvent(ctx.context, {
					type: "price.retrieved",
					data: buildEventData({
						domain: "price",
						action: "retrieved",
						resource: price,
						request: getPriceRequestMeta(ctx, route, startedAt, 200),
					}),
				});

				return ctx.json(price, { status: 200 });
			} catch (error) {
				emitPriceFailure(ctx, {
					type: "price.retrieve_failed",
					route,
					startedAt,
					error,
					priceId: ctx.params.id,
				});
				throw error;
			}
		},
	);

export const updatePrice = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/prices/:id",
		{
			method: "PUT",
			operationId: "updatePrice",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: priceRetrieveSchema,
			body: priceUpdateSchema,
			metadata: {
				$Infer: {
					body: {} as PriceUpdateRequest,
				},
				openapi: openapi({
					summary: "Update a price",
					tags: ["Prices"],
					description:
						"Update an existing price. Only active status and metadata can be modified.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										active: { type: "boolean" },
										currency_options: {
											type: "object",
											additionalProperties: {
												type: "object",
												properties: {
													unit_amount: {
														type: "integer",
														minimum: 0,
														nullable: true,
													},
													billing_thresholds: {
														type: "object",
														nullable: true,
														required: ["amount_gte"],
														properties: {
															amount_gte: {
																type: "integer",
																minimum: 1,
															},
														},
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
							},
						},
					},
					responses: {
						"200": {
							description: "Price updated successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: priceResponseOpenApiSchema,
								},
							},
						},
						"400": {
							description: "Invalid request body, or the product is not active",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"PRODUCT_NOT_ACTIVE",
											"INVALID_AMOUNT",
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
										"PRODUCT_NOT_FOUND",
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
										"PRICE_ALREADY_ARCHIVED",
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
			const route = "/prices/:id";
			const { id } = ctx.params;
			const { active, currency_options, metadata } = ctx.body;

			try {
				const existing = await ctx.context.internalAdapter.findPriceById(id, {
					includeArchived: true,
				});

				if (!existing) {
					throw new ApiError(
						`No price found with id: '${id}'`,
						"PRICE_NOT_FOUND",
						404,
					);
				}

				if (existing.archived_at) {
					throw new ApiError(
						`Price '${id}' is already archived`,
						"PRICE_ALREADY_ARCHIVED",
						409,
						{ archived_at: existing.archived_at },
					);
				}

				refuseUnchargeablePriceAmounts(ctx.context.paymentRegistry.router(), {
					type: existing.type,
					currency: existing.currency,
					currency_options,
				});

				if (active === true && existing.active !== true) {
					const product = await ctx.context.internalAdapter.findProductById(
						existing.product_id,
					);

					if (!product) {
						throw new ApiError(
							`No product found with id: '${existing.product_id}'`,
							"PRODUCT_NOT_FOUND",
							404,
						);
					}

					if (!product.active) {
						throw new ApiError(
							`Product '${existing.product_id}' is not active`,
							"PRODUCT_NOT_ACTIVE",
							400,
						);
					}
				}

				if (
					(active === undefined || active === existing.active) &&
					currency_options === undefined &&
					(metadata === undefined ||
						isDeepStrictEqual(metadata, existing.metadata))
				) {
					return ctx.json(existing, { status: 200 });
				}

				const previousAttributes: Record<string, unknown> = {};
				if (active !== undefined && active !== existing.active) {
					previousAttributes.active = existing.active;
				}
				if (currency_options !== undefined) {
					previousAttributes.currency_options = existing.currency_options;
				}
				if (metadata !== undefined) {
					previousAttributes.metadata = existing.metadata;
				}

				const { result, event } = await atomicStateChange<PriceResponse>(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						execute: () =>
							ctx.context.internalAdapter.updatePrice(id, {
								active,
								currency_options,
								metadata,
							}),
						event: (price) => ({
							type: EventsEnum.PRICE_UPDATED,
							data: { price, previous_attributes: previousAttributes },
							object_type: "price",
							object_id: price.id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.PRICE_UPDATED,
								price.id,
							),
						}),
						afterEvent: async ({ result: price, event }) => {
							await ctx.context.internalAdapter.createAuditLog({
								action: AuditAction.UPDATE,
								actor_type: AuditActor.API,
								object_type: "price",
								object_id: price.id,
								changes: {
									before: previousAttributes,
									after: price,
								},
								api_version: event.api_version,
								ip_address: getAuditIpAddress(ctx.request, ctx.context.options),
								user_agent: ctx.request?.headers.get("user-agent") ?? undefined,
								metadata: { request_id: ctx.context.requestId },
							});
						},
					},
				);

				await runPostCommitEffects(ctx, {
					event,
					scope: "price.update",
					task: async () => {
						emitEvent(ctx.context, {
							type: "price.updated",
							data: buildEventData({
								domain: "price",
								action: "updated",
								resource: result,
								request: getPriceRequestMeta(ctx, route, startedAt, 200),
								apiEvent: getPriceApiEventMeta(event),
								details: {
									previousAttributes,
								},
							}),
						});
					},
				});

				return ctx.json(result, { status: 200 });
			} catch (error) {
				emitPriceFailure(ctx, {
					type: "price.update_failed",
					route,
					startedAt,
					error,
					priceId: id,
					input: ctx.body,
				});
				throw error;
			}
		},
	);

export const archivePrice = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/prices/:id",
		{
			method: "DELETE",
			operationId: "archivePrice",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.delete],
			params: priceRetrieveSchema,
			metadata: {
				$Infer: {
					body: {},
				},
				openapi: openapi({
					summary: "Archive a price",
					tags: ["Prices"],
					description:
						"Archive a price. Archived prices can no longer be used for new subscriptions or purchases.",
					responses: {
						"200": {
							description: "Price archived successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: priceDeleteResponseOpenApiSchema,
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
							description: "Conflicts with the current state",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PRICE_ALREADY_ARCHIVED",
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
			const route = "/prices/:id";

			try {
				const { id } = ctx.params;
				const existing = await ctx.context.internalAdapter.findPriceById(id, {
					includeArchived: true,
				});

				if (!existing) {
					throw new ApiError(
						`No price found with id: '${id}'`,
						"PRICE_NOT_FOUND",
						404,
					);
				}

				if (existing.archived_at) {
					throw new ApiError(
						`Price '${id}' is already archived`,
						"PRICE_ALREADY_ARCHIVED",
						409,
						{ archived_at: existing.archived_at },
					);
				}

				const { result, event } = await atomicStateChange<PriceDeleteResponse>(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						execute: () => ctx.context.internalAdapter.archivePrice(id),
						event: () => ({
							type: EventsEnum.PRICE_DELETED,
							data: {
								price: { id, object: "price", deleted: true },
							},
							object_type: "price",
							object_id: id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.PRICE_DELETED,
								id,
							),
						}),
						afterEvent: async ({ result: price, event }) => {
							await ctx.context.internalAdapter.createAuditLog({
								action: AuditAction.DELETE,
								actor_type: AuditActor.API,
								object_type: "price",
								object_id: price.id,
								changes: { before: existing },
								api_version: event.api_version,
								ip_address: getAuditIpAddress(ctx.request, ctx.context.options),
								user_agent: ctx.request?.headers.get("user-agent") ?? undefined,
								metadata: { request_id: ctx.context.requestId },
							});
						},
					},
				);

				await runPostCommitEffects(ctx, {
					event,
					scope: "price.archive",
					task: async () => {
						emitEvent(ctx.context, {
							type: "price.archived",
							data: buildEventData({
								domain: "price",
								action: "archived",
								resource: result,
								request: getPriceRequestMeta(ctx, route, startedAt, 200),
								apiEvent: getPriceApiEventMeta(event),
								details: {
									previous: existing,
								},
							}),
						});
					},
				});

				return ctx.json(result, { status: 200 });
			} catch (error) {
				emitPriceFailure(ctx, {
					type: "price.archive_failed",
					route,
					startedAt,
					error,
					priceId: ctx.params.id,
				});
				throw error;
			}
		},
	);

export const listPrices = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/prices",
		{
			method: "GET",
			operationId: "listPrices",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: priceListSchema,
			metadata: {
				$Infer: {
					query: {} as PriceListRequest,
				},
				openapi: openapi({
					summary: "List prices",
					tags: ["Prices"],
					description: "List all prices with optional filtering.",
					parameters: [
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
							schema: publicIdOpenApi("price"),
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: publicIdOpenApi("price"),
							description: endingBeforeDescription,
						},
						{
							name: "product_id",
							in: "query",
							required: false,
							schema: publicIdOpenApi("prod"),
						},
						{
							name: "active",
							in: "query",
							required: false,
							schema: { type: "boolean" },
							description:
								"Filters on the price's own active flag. A price of an inactive product cannot be sold.",
						},
						{
							name: "currency",
							in: "query",
							required: false,
							schema: { type: "string", enum: priceCurrencyEnum },
						},
						{
							name: "type",
							in: "query",
							required: false,
							schema: { type: "string", enum: priceTypeEnum },
						},
						{
							name: "pricing_model",
							in: "query",
							required: false,
							schema: {
								type: "string",
								enum: priceModelEnum,
							},
						},
					],
					responses: {
						"200": {
							description: "A paginated list of prices",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: priceListResponseOpenApiSchema,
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
			const route = "/prices";
			const {
				limit,
				starting_after,
				ending_before,
				product_id,
				active,
				currency,
				type,
				pricing_model,
			} = ctx.query;

			try {
				const resolvedCurrency = toPriceCurrency(currency);
				const resolvedType = toPriceType(type);
				const resolvedPricingModel = toPriceModel(pricing_model);

				const result = await ctx.context.internalAdapter.listPrices(
					limit,
					starting_after,
					ending_before,
					{
						product_id,
						active,
						currency: resolvedCurrency,
						type: resolvedType,
						pricing_model: resolvedPricingModel,
					},
				);

				emitEvent(ctx.context, {
					type: "price.listed",
					data: buildEventData({
						domain: "price",
						action: "listed",
						request: getPriceRequestMeta(ctx, route, startedAt, 200),
						details: {
							filters: {
								product_id,
								active,
								currency: resolvedCurrency,
								type: resolvedType,
								pricing_model: resolvedPricingModel,
								limit,
								starting_after,
								ending_before,
							},
							summary: {
								count: result.data.length,
								hasMore: result.has_more,
							},
						},
					}),
				});

				return ctx.json(result, { status: 200 });
			} catch (error) {
				emitPriceFailure(ctx, {
					type: "price.list_failed",
					route,
					startedAt,
					error,
					input: {
						product_id,
						active,
						currency: toPriceCurrency(currency),
						type: toPriceType(type),
						pricing_model: toPriceModel(pricing_model),
						limit,
						starting_after,
						ending_before,
					},
				});
				throw error;
			}
		},
	);
