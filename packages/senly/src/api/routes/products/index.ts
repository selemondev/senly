import { isDeepStrictEqual } from "node:util";

import { ApiError } from "@senly/errors";
import {
	AuditAction,
	AuditActor,
	EventsEnum,
	TaxBehavior,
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
import {
	dunningOverrideOpenApi,
	openapi,
	publicIdOpenApi,
} from "@/core/api/utils/openapi";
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
import { isUniqueConstraintViolation } from "@/core/idempotency";
import type {
	ProductCreateRequest,
	ProductDeleteResponse,
	ProductListRequest,
	ProductResponse,
	ProductUpdateRequest,
} from "@/core/schemas";
import {
	productCreateRequestSchema,
	productListRequestSchema,
	productRetrieveRequestSchema,
	productUpdateRequestSchema,
	PUBLISHED_CURRENCIES,
} from "@/core/schemas";
import { validateDunningOverride } from "@/core/subscriptions/retry-policy";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { getAuditIpAddress } from "@/core/utils/request-ip";

import { createPaymentEndpoint } from "../..";

const usageAggregationEnum = Object.values(UsageAggregation);

type ProductRouteContext = {
	context: PaymentContext & { requestId?: string };
	request?: Request;
};

const getProductRequestMeta = (
	ctx: ProductRouteContext,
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

const getProductApiEventMeta = (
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

// STRUCTURAL: a caught throwable has no type; unrecognised ones are returned for the caller to rethrow.
const mapProductRouteError = (
	cause: unknown,
	attemptedName?: string,
): unknown => {
	if (
		cause instanceof ApiError ||
		!(cause instanceof Error) ||
		!attemptedName
	) {
		return cause;
	}

	if (isUniqueConstraintViolation(cause)) {
		return new ApiError(
			`A product with name '${attemptedName}' already exists`,
			"PRODUCT_NAME_TAKEN",
			409,
		);
	}

	return cause;
};

const emitProductFailure = (
	ctx: ProductRouteContext,
	options: {
		type: string;
		route: string;
		startedAt: number;
		error: unknown;
		productId?: string | null;
		input?: Record<string, unknown>;
	},
) => {
	const errorMeta = getErrorMeta(options.error);

	emitEvent(ctx.context, {
		type: options.type,
		data: buildEventData({
			domain: "product",
			action: options.type.replace(/^product\./, ""),
			outcome: "failed",
			resource: options.productId ? { id: options.productId } : null,
			request: getProductRequestMeta(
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

export const createProduct = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/products",
		{
			method: "POST",
			operationId: "createProduct",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: productCreateRequestSchema,
			metadata: {
				$Infer: {
					body: {} as ProductCreateRequest,
				},
				openapi: openapi({
					summary: "Create a product",
					tags: ["Products"],
					description: "Create a new product.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										name: {
											type: "string",
											minLength: 1,
											maxLength: 255,
										},
										description: {
											type: "string",
											maxLength: 500,
										},
										images: {
											type: "array",
											items: {
												type: "string",
												format: "uri",
											},
										},
										type: {
											type: "string",
											enum: ["good", "service"],
											default: "service",
										},
										active: {
											type: "boolean",
											default: true,
										},
										metadata: {
											type: "object",
											additionalProperties: { type: "string" },
										},
										dunning: dunningOverrideOpenApi(),
										marketing_features: {
											type: "array",
											items: {
												type: "object",
												properties: {
													name: { type: "string" },
												},
												required: ["name"],
											},
										},
										package_dimensions: {
											type: "object",
											properties: {
												height: { type: "number" },
												length: { type: "number" },
												weight: { type: "number" },
												width: { type: "number" },
											},
											required: ["height", "length", "weight", "width"],
										},
										shippable: {
											type: "boolean",
										},
										url: {
											type: "string",
											format: "uri",
										},
										default_price_data: {
											type: "object",
											properties: {
												unit_amount: {
													type: "integer",
													minimum: 0,
												},
												meter_id: { type: "string" },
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
													enum: ["ONE_TIME", "RECURRING", "METERED"],
												},
												pricing_model: {
													type: "string",
													enum: [
														"FLAT",
														"PER_UNIT",
														"TIERED",
														"VOLUME",
														"PACKAGE",
													],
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
															enum: ["UP", "DOWN", "NEAREST"],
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
													enum: Object.values(TaxBehavior),
													default: TaxBehavior.EXCLUSIVE,
												},
												metadata: {
													type: "object",
													additionalProperties: { type: "string" },
												},
											},
											required: ["unit_amount", "currency"],
										},
										tax: {
											type: "number",
											minimum: 0,
											maximum: 100,
											description:
												"Tax rate in percent, with at most two decimals, such as 7.5.",
										},
									},
									required: ["name"],
								},
							},
						},
					},
					responses: {
						"201": {
							description: "Product created successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										$ref: "#/components/schemas/Product",
									},
								},
							},
						},
						"400": {
							description:
								"Invalid request body, or a usage aggregation without a meter",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"USAGE_AGGREGATION_NEEDS_METER",
											"INVALID_DUNNING_OVERRIDE",
											"BILLING_THRESHOLDS_NOT_SUPPORTED",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"409": {
							description: "A product with this name already exists",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PRODUCT_ALREADY_EXISTS",
										"PRODUCT_NAME_TAKEN",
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
			const route = "/products";

			try {
				if (ctx.body.dunning) {
					validateDunningOverride(ctx.context.dunning, ctx.body.dunning);
				}
				const existingByName =
					await ctx.context.internalAdapter.findProductByName(ctx.body.name);

				if (existingByName) {
					throw new ApiError(
						`A product with name '${ctx.body.name}' already exists`,
						"PRODUCT_NAME_TAKEN",
						409,
					);
				}

				const { result, event } = await atomicStateChange<ProductResponse>(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						execute: () => ctx.context.internalAdapter.createProduct(ctx.body),
						event: (product) => ({
							type: EventsEnum.PRODUCT_CREATED,
							data: { product },
							object_type: "product",
							object_id: product.id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.PRODUCT_CREATED,
								product.id,
							),
						}),
						afterEvent: async ({ result: product, event }) => {
							await ctx.context.internalAdapter.createAuditLog({
								action: AuditAction.CREATE,
								actor_type: AuditActor.API,
								object_type: "product",
								object_id: product.id,
								changes: { after: product },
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
					scope: "product.create",
					task: async () => {
						emitEvent(ctx.context, {
							type: "product.created",
							data: buildEventData({
								domain: "product",
								action: "created",
								resource: result,
								request: getProductRequestMeta(ctx, route, startedAt, 201),
								apiEvent: getProductApiEventMeta(event),
							}),
						});
					},
				});

				return ctx.json(result, { status: 201 });
			} catch (error) {
				const mappedError = mapProductRouteError(error, ctx.body.name);
				emitProductFailure(ctx, {
					type: "product.create_failed",
					route,
					startedAt,
					error: mappedError,
					input: ctx.body,
				});
				throw mappedError;
			}
		},
	);

export const retrieveProduct = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/products/:id",
		{
			method: "GET",
			operationId: "retrieveProduct",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: productRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Retrieve a product",
					tags: ["Products"],
					description: "Retrieve a product by its ID.",
					responses: {
						"200": {
							description: "Product retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										$ref: "#/components/schemas/Product",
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
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const route = "/products/:id";

			try {
				const { id } = ctx.params;
				const product = await ctx.context.internalAdapter.findProductById(id);

				if (!product) {
					throw new ApiError(
						`No product found with id: '${id}'`,
						"PRODUCT_NOT_FOUND",
						404,
					);
				}

				emitEvent(ctx.context, {
					type: "product.retrieved",
					data: buildEventData({
						domain: "product",
						action: "retrieved",
						resource: product,
						request: getProductRequestMeta(ctx, route, startedAt, 200),
					}),
				});

				return ctx.json(product, { status: 200 });
			} catch (error) {
				emitProductFailure(ctx, {
					type: "product.retrieve_failed",
					route,
					startedAt,
					error,
					productId: ctx.params.id,
				});
				throw error;
			}
		},
	);

export const updateProduct = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/products/:id",
		{
			method: "PUT",
			operationId: "updateProduct",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: productRetrieveRequestSchema,
			body: productUpdateRequestSchema,
			metadata: {
				$Infer: {
					body: {} as ProductUpdateRequest,
				},
				openapi: openapi({
					summary: "Update a product",
					tags: ["Products"],
					description:
						"Update an existing product. Only the provided fields will be updated.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										name: {
											type: "string",
											minLength: 1,
											maxLength: 255,
										},
										description: {
											type: "string",
											maxLength: 500,
										},
										images: {
											type: "array",
											items: {
												type: "string",
												format: "uri",
											},
										},
										type: {
											type: "string",
											enum: ["good", "service"],
										},
										active: {
											type: "boolean",
										},
										metadata: {
											type: "object",
											additionalProperties: { type: "string" },
										},
										dunning: dunningOverrideOpenApi({ nullable: true }),
										marketing_features: {
											type: "array",
											items: {
												type: "object",
												properties: {
													name: { type: "string" },
												},
												required: ["name"],
											},
										},
										package_dimensions: {
											type: "object",
											nullable: true,
											properties: {
												height: { type: "number" },
												length: { type: "number" },
												weight: { type: "number" },
												width: { type: "number" },
											},
											required: ["height", "length", "weight", "width"],
										},
										shippable: {
											type: "boolean",
										},
										default_price: {
											type: "string",
										},
										default_price_data: {
											type: "object",
											properties: {
												unit_amount: {
													type: "integer",
													minimum: 0,
												},
												meter_id: { type: "string" },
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
													enum: ["ONE_TIME", "RECURRING", "METERED"],
												},
												pricing_model: {
													type: "string",
													enum: [
														"FLAT",
														"PER_UNIT",
														"TIERED",
														"VOLUME",
														"PACKAGE",
													],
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
															enum: ["UP", "DOWN", "NEAREST"],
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
													enum: Object.values(TaxBehavior),
													default: TaxBehavior.EXCLUSIVE,
												},
												metadata: {
													type: "object",
													additionalProperties: { type: "string" },
												},
											},
											required: ["unit_amount", "currency"],
										},
										url: {
											type: "string",
											format: "uri",
											nullable: true,
										},
									},
								},
							},
						},
					},
					responses: {
						"200": {
							description: "Product updated successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										$ref: "#/components/schemas/Product",
									},
								},
							},
						},
						"400": {
							description:
								"Invalid request, or a usage aggregation without a meter",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"USAGE_AGGREGATION_NEEDS_METER",
											"INVALID_DUNNING_OVERRIDE",
											"BILLING_THRESHOLDS_NOT_SUPPORTED",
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
						"409": {
							description: "A product with this name already exists",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PRODUCT_ALREADY_EXISTS",
										"PRODUCT_NAME_TAKEN",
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
			const route = "/products/:id";
			const { id } = ctx.params;

			try {
				const existing = await ctx.context.internalAdapter.findProductById(id);

				if (!existing) {
					throw new ApiError(
						`No product found with id: '${id}'`,
						"PRODUCT_NOT_FOUND",
						404,
					);
				}

				if (ctx.body.dunning) {
					validateDunningOverride(ctx.context.dunning, ctx.body.dunning);
				}

				if (ctx.body.name && ctx.body.name !== existing.name) {
					const existingByName =
						await ctx.context.internalAdapter.findProductByName(ctx.body.name);

					if (existingByName && existingByName.id !== existing.id) {
						throw new ApiError(
							`A product with name '${ctx.body.name}' already exists`,
							"PRODUCT_NAME_TAKEN",
							409,
						);
					}
				}

				const body = ctx.body;
				if (
					body.default_price_data === undefined &&
					(body.name === undefined || body.name === existing.name) &&
					(body.description === undefined ||
						body.description === existing.description) &&
					(body.images === undefined ||
						isDeepStrictEqual(body.images, existing.images)) &&
					(body.type === undefined || body.type === existing.type) &&
					(body.active === undefined || body.active === existing.active) &&
					(body.metadata === undefined ||
						isDeepStrictEqual(body.metadata, existing.metadata)) &&
					(body.dunning === undefined ||
						isDeepStrictEqual(body.dunning, existing.dunning)) &&
					(body.marketing_features === undefined ||
						isDeepStrictEqual(
							body.marketing_features,
							existing.marketing_features,
						)) &&
					(body.package_dimensions === undefined ||
						isDeepStrictEqual(
							body.package_dimensions,
							existing.package_dimensions,
						)) &&
					(body.shippable === undefined ||
						body.shippable === existing.shippable) &&
					(body.url === undefined || body.url === existing.url) &&
					(body.default_price === undefined ||
						body.default_price === existing.default_price?.id)
				) {
					return ctx.json(existing, { status: 200 });
				}

				const previousAttributes: Record<string, unknown> = {};
				if (ctx.body.name !== undefined) {
					previousAttributes.name = existing.name;
				}
				if (ctx.body.description !== undefined) {
					previousAttributes.description = existing.description;
				}
				if (ctx.body.images !== undefined) {
					previousAttributes.images = existing.images;
				}
				if (ctx.body.type !== undefined) {
					previousAttributes.type = existing.type;
				}
				if (ctx.body.active !== undefined) {
					previousAttributes.active = existing.active;
				}
				if (ctx.body.metadata !== undefined) {
					previousAttributes.metadata = existing.metadata;
				}
				if (ctx.body.marketing_features !== undefined) {
					previousAttributes.marketing_features = existing.marketing_features;
				}
				if (ctx.body.package_dimensions !== undefined) {
					previousAttributes.package_dimensions = existing.package_dimensions;
				}
				if (ctx.body.shippable !== undefined) {
					previousAttributes.shippable = existing.shippable;
				}
				if (ctx.body.url !== undefined) {
					previousAttributes.url = existing.url;
				}
				if (ctx.body.dunning !== undefined) {
					previousAttributes.dunning = existing.dunning;
				}
				if (ctx.body.default_price !== undefined) {
					previousAttributes.default_price = existing.default_price;
				}
				if (ctx.body.default_price_data !== undefined) {
					previousAttributes.default_price = existing.default_price;
				}

				const { result, event } = await atomicStateChange<ProductResponse>(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						execute: () =>
							ctx.context.internalAdapter.updateProduct(id, ctx.body),
						event: (product) => ({
							type: EventsEnum.PRODUCT_UPDATED,
							data: { product, previous_attributes: previousAttributes },
							object_type: "product",
							object_id: product.id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.PRODUCT_UPDATED,
								product.id,
							),
						}),
						afterEvent: async ({ result: product, event }) => {
							await ctx.context.internalAdapter.createAuditLog({
								action: AuditAction.UPDATE,
								actor_type: AuditActor.API,
								object_type: "product",
								object_id: product.id,
								changes: {
									before: previousAttributes,
									after: product,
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
					scope: "product.update",
					task: async () => {
						emitEvent(ctx.context, {
							type: "product.updated",
							data: buildEventData({
								domain: "product",
								action: "updated",
								resource: result,
								request: getProductRequestMeta(ctx, route, startedAt, 200),
								apiEvent: getProductApiEventMeta(event),
								details: {
									previousAttributes,
								},
							}),
						});
					},
				});

				return ctx.json(result, { status: 200 });
			} catch (error) {
				const mappedError = mapProductRouteError(error, ctx.body.name);
				emitProductFailure(ctx, {
					type: "product.update_failed",
					route,
					startedAt,
					error: mappedError,
					productId: id,
					input: ctx.body,
				});
				throw mappedError;
			}
		},
	);

export const deleteProduct = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/products/:id",
		{
			method: "DELETE",
			operationId: "deleteProduct",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.delete],
			params: productRetrieveRequestSchema,
			metadata: {
				$Infer: {
					body: {},
				},
				openapi: openapi({
					summary: "Delete a product",
					tags: ["Products"],
					description:
						"Delete a product. A product can only be deleted if it has no active prices.",
					responses: {
						"200": {
							description: "Product deleted successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											id: publicIdOpenApi("prod"),
											object: {
												type: "string",
												enum: ["product"],
											},
											deleted: {
												type: "boolean",
												enum: [true],
											},
										},
										required: ["id", "object", "deleted"],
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
						"409": {
							description: "Product is active and has active prices",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PRODUCT_HAS_ACTIVE_PRICES",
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
			const route = "/products/:id";

			try {
				const { id } = ctx.params;
				const existing = await ctx.context.internalAdapter.findProductById(id);

				if (!existing) {
					throw new ApiError(
						`No product found with id: '${id}'`,
						"PRODUCT_NOT_FOUND",
						404,
					);
				}

				const { result, event } =
					await atomicStateChange<ProductDeleteResponse>(
						ctx.context.adapter,
						ctx.context.internalAdapter,
						{
							execute: async () => {
								if (
									existing.active &&
									(
										await ctx.context.internalAdapter.findActivePricesByProduct(
											id,
										)
									).length > 0
								) {
									throw new ApiError(
										"Cannot delete an active product with active prices. Deactivate the product or all its prices first.",
										"PRODUCT_HAS_ACTIVE_PRICES",
										409,
									);
								}

								return ctx.context.internalAdapter.deleteProduct(id);
							},
							event: (product) => ({
								type: EventsEnum.PRODUCT_DELETED,
								data: {
									product: { id: product.id, object: "product", deleted: true },
								},
								object_type: "product",
								object_id: product.id,
								api_version: ctx.context.version,
								request_id: ctx.context.requestId,
								idempotency_key: generateEventIdempotencyKey(
									EventsEnum.PRODUCT_DELETED,
									product.id,
								),
							}),
							afterEvent: async ({ result: product, event }) => {
								await ctx.context.internalAdapter.createAuditLog({
									action: AuditAction.DELETE,
									actor_type: AuditActor.API,
									object_type: "product",
									object_id: product.id,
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
					scope: "product.delete",
					task: async () => {
						emitEvent(ctx.context, {
							type: "product.deleted",
							data: buildEventData({
								domain: "product",
								action: "deleted",
								resource: result,
								request: getProductRequestMeta(ctx, route, startedAt, 200),
								apiEvent: getProductApiEventMeta(event),
								details: {
									previous: existing,
								},
							}),
						});
					},
				});

				return ctx.json(result, { status: 200 });
			} catch (error) {
				emitProductFailure(ctx, {
					type: "product.delete_failed",
					route,
					startedAt,
					error,
					productId: ctx.params.id,
				});
				throw error;
			}
		},
	);

export const listProducts = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/products",
		{
			method: "GET",
			operationId: "listProducts",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: productListRequestSchema,
			metadata: {
				$Infer: {
					query: {} as ProductListRequest,
				},
				openapi: openapi({
					summary: "List products",
					tags: ["Products"],
					description:
						"List all products, with optional filtering and cursor-based pagination.",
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
							schema: publicIdOpenApi("prod"),
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: publicIdOpenApi("prod"),
							description: endingBeforeDescription,
						},
						{
							name: "active",
							in: "query",
							required: false,
							schema: {
								type: "boolean",
								description: "Filter by active status.",
							},
						},
					],
					responses: {
						"200": {
							description: "A paginated list of products",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											object: {
												type: "string",
												enum: ["list"],
											},
											data: {
												type: "array",
												items: {
													$ref: "#/components/schemas/Product",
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
			const route = "/products";
			const { limit, starting_after, ending_before, active } = ctx.query;

			try {
				const products = await ctx.context.internalAdapter.listProducts(
					limit,
					starting_after,
					ending_before,
					{ active },
				);

				emitEvent(ctx.context, {
					type: "product.listed",
					data: buildEventData({
						domain: "product",
						action: "listed",
						request: getProductRequestMeta(ctx, route, startedAt, 200),
						details: {
							filters: {
								active,
								limit,
								starting_after,
								ending_before,
							},
							summary: {
								count: products.data.length,
								hasMore: products.has_more,
							},
						},
					}),
				});

				return ctx.json(products, { status: 200 });
			} catch (error) {
				emitProductFailure(ctx, {
					type: "product.list_failed",
					route,
					startedAt,
					error,
					input: {
						active,
						limit,
						starting_after,
						ending_before,
					},
				});
				throw error;
			}
		},
	);
