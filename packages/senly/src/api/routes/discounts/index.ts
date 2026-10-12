import { ApiError } from "@senly/errors";
import { AuditAction, AuditActor, EventsEnum } from "@senly/shared";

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
	SenlyErrorEventMeta,
	SenlyRequestEventMeta,
} from "@/core/api/utils/event-schema";
import { buildEventData } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { openapi } from "@/core/api/utils/openapi";
import {
	internalErrorResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
} from "@/core/api/utils/openapi-responses";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { getDurationMs } from "@/core/api/utils/request-timing";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { realClock } from "@/core/context/clock";
import type {
	DiscountCreateRequest,
	DiscountUpdateRequest,
} from "@/core/schemas";
import {
	discountCreateRequestSchema,
	discountListRequestSchema,
	discountUpdateRequestSchema,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

const getDiscountEventRequestMeta = (
	ctx: {
		context: PaymentContext & { requestId?: string };
		request?: Request;
	},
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

const getDiscountApiEventMeta = (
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

const getDiscountErrorMeta = (cause: unknown): SenlyErrorEventMeta => {
	if (cause instanceof ApiError) {
		return {
			name: cause.name,
			message: cause.message,
			code: cause.errorCode,
			statusCode: Number(cause.statusCode),
		};
	}

	if (cause instanceof Error) {
		return {
			name: cause.name,
			message: cause.message,
			code: "INTERNAL_SERVER_ERROR",
			statusCode: 500,
		};
	}

	return {
		name: "Error",
		message: String(cause),
		code: "INTERNAL_SERVER_ERROR",
		statusCode: 500,
	};
};

const emitDiscountFailure = (
	ctx: {
		context: PaymentContext & { requestId?: string };
		request?: Request;
	},
	options: {
		type: string;
		route: string;
		startedAt: number;
		error: unknown;
		discountId?: string | null;
		input?: Record<string, unknown>;
	},
) => {
	const errorMeta = getDiscountErrorMeta(options.error);

	emitEvent(ctx.context, {
		type: options.type,
		data: buildEventData({
			domain: "discount",
			action: options.type.replace(/^discount\./, ""),
			outcome: "failed",
			resource: options.discountId ? { id: options.discountId } : null,
			request: getDiscountEventRequestMeta(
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

export const createDiscount = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/discounts",
		{
			method: "POST",
			operationId: "createDiscount",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: discountCreateRequestSchema,
			metadata: {
				$Infer: {
					body: {} as DiscountCreateRequest,
				},
				openapi: openapi({
					summary: "Create a discount",
					tags: ["Discounts"],
					description:
						"Create a new discount. A discount defines a reusable set of rules that can be scoped to specific products, prices, or customers.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										code: {
											type: "string",
											minLength: 1,
											maxLength: 50,
											description:
												"Unique code customers can enter to apply this discount.",
										},
										name: {
											type: "string",
											maxLength: 255,
											description: "Human-readable name for the discount.",
										},
										description: {
											type: "string",
											description: "Optional description of the discount.",
										},
										type: {
											type: "string",
											enum: ["FIXED_AMOUNT", "PERCENTAGE"],
											default: "FIXED_AMOUNT",
											description:
												"The type of discount. FIXED_AMOUNT subtracts a fixed value, PERCENTAGE subtracts a percentage.",
										},
										value: {
											type: "integer",
											minimum: 1,
											description:
												"The discount value. For FIXED_AMOUNT, this is in the smallest currency unit. For PERCENTAGE, this is 1-100.",
										},
										minimum_amount: {
											type: "integer",
											minimum: 0,
											description:
												"Minimum order amount (in smallest currency unit) required to apply this discount.",
										},
										maximum_discount_amount: {
											type: "integer",
											minimum: 0,
											description:
												"Maximum discount amount (in smallest currency unit). Useful for capping percentage discounts.",
										},
										max_uses: {
											type: "integer",
											minimum: 1,
											description:
												"Maximum total number of times this discount can be redeemed across all customers.",
										},
										max_uses_per_customer: {
											type: "integer",
											minimum: 1,
											default: 1,
											description:
												"Maximum number of times a single customer can redeem this discount.",
										},
										duration: {
											type: "string",
											enum: ["ONCE", "REPEATING", "FOREVER"],
											default: "ONCE",
											description:
												"How long the discount applies. ONCE for a single invoice, REPEATING for a set number of months, FOREVER for all future invoices.",
										},
										duration_in_months: {
											type: "integer",
											minimum: 1,
											description:
												"Number of months the discount applies. Required when duration is REPEATING.",
										},
										starts_at: {
											type: "integer",
											description:
												"Unix timestamp when the discount becomes valid.",
										},
										expires_at: {
											type: "integer",
											description:
												"Unix timestamp when the discount expires. Must be after starts_at.",
										},
										applies_to_all_products: {
											type: "boolean",
											default: false,
											description:
												"If true, the discount applies to all products.",
										},
										applies_to_all_prices: {
											type: "boolean",
											default: false,
											description:
												"If true, the discount applies to all prices.",
										},
										applies_to_all_customers: {
											type: "boolean",
											default: true,
											description:
												"If true, any customer can use the discount.",
										},
										first_time_customer_only: {
											type: "boolean",
											default: false,
											description:
												"If true, only customers with no prior purchases can use this discount.",
										},
										product_ids: {
											type: "array",
											items: { type: "string", format: "uuid" },
											description:
												"List of product IDs this discount applies to. Ignored if applies_to_all_products is true.",
										},
										price_ids: {
											type: "array",
											items: { type: "string", format: "uuid" },
											description:
												"List of price IDs this discount applies to. Ignored if applies_to_all_prices is true.",
										},
										customer_ids: {
											type: "array",
											items: { type: "string", format: "uuid" },
											description:
												"List of customer IDs allowed to use this discount. Ignored if applies_to_all_customers is true.",
										},
										metadata: {
											type: "object",
											additionalProperties: { type: "string" },
											description: "Arbitrary key-value pairs.",
										},
									},
									required: [
										"code",
										"value",
										"minimum_amount",
										"maximum_discount_amount",
									],
								},
							},
						},
					},
					responses: {
						"201": {
							description: "Discount created successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											id: { type: "string", format: "uuid" },
											object: { type: "string", enum: ["discount"] },
											code: { type: "string" },
											name: { type: "string", nullable: true },
											description: { type: "string", nullable: true },
											type: {
												type: "string",
												enum: ["FIXED_AMOUNT", "PERCENTAGE"],
											},
											value: { type: "integer" },
											minimum_amount: { type: "integer" },
											maximum_discount_amount: { type: "integer" },
											max_uses: { type: "integer", nullable: true },
											max_uses_per_customer: { type: "integer" },
											duration: {
												type: "string",
												enum: ["ONCE", "REPEATING", "FOREVER"],
											},
											duration_in_months: { type: "integer", nullable: true },
											starts_at: { type: "integer", nullable: true },
											expires_at: { type: "integer", nullable: true },
											applies_to_all_products: { type: "boolean" },
											applies_to_all_prices: { type: "boolean" },
											applies_to_all_customers: { type: "boolean" },
											first_time_customer_only: { type: "boolean" },
											active: { type: "boolean" },
											times_redeemed: { type: "integer" },
											metadata: {
												type: "object",
												additionalProperties: { type: "string" },
											},
											created_at: {
												type: "integer",
												description: "Unix timestamp",
											},
											updated_at: {
												type: "integer",
												nullable: true,
												description: "Unix timestamp",
											},
										},
										required: [
											"id",
											"object",
											"code",
											"type",
											"value",
											"minimum_amount",
											"maximum_discount_amount",
											"max_uses_per_customer",
											"duration",
											"applies_to_all_products",
											"applies_to_all_prices",
											"applies_to_all_customers",
											"first_time_customer_only",
											"active",
											"times_redeemed",
											"created_at",
										],
									},
								},
							},
						},
						"400": {
							description: "Invalid request",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											error: {
												type: "object",
												properties: {
													type: {
														type: "string",
														enum: ["invalid_request_error"],
													},
													code: {
														type: "string",
														enum: [
															"INVALID_JSON",
															"INVALID_FIELD_TYPE",
															"PERCENTAGE_VALUE_OUT_OF_RANGE",
															"DURATION_IN_MONTHS_REQUIRED",
															"STARTS_AT_MUST_BE_BEFORE_EXPIRES_AT",
														],
													},
													message: { type: "string" },
													param: {
														type: "string",
														description: "The field that caused the error",
													},
													request_id: { type: "string" },
												},
												required: ["type", "code", "message"],
											},
										},
									},
								},
							},
						},
						"409": {
							description: "A discount with this code already exists",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											error: {
												type: "object",
												properties: {
													type: {
														type: "string",
														enum: ["invalid_request_error"],
													},
													code: {
														type: "string",
														enum: ["DISCOUNT_CODE_TAKEN"],
													},
													message: { type: "string" },
													request_id: { type: "string" },
												},
												required: ["type", "code", "message"],
											},
										},
									},
								},
							},
						},
						"422": {
							description: "Validation failed",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											error: {
												type: "object",
												properties: {
													type: { type: "string", enum: ["validation_error"] },
													code: {
														type: "string",
														enum: [
															"INVALID_CODE",
															"INVALID_VALUE",
															"INVALID_DURATION",
															"INVALID_UUID",
														],
													},
													message: { type: "string" },
													param: {
														type: "string",
														description: "The field that failed validation",
													},
													request_id: { type: "string" },
												},
												required: ["type", "code", "message"],
											},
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
			const startedAt = realClock.now().getTime();
			const {
				code,
				name,
				description,
				type,
				value,
				minimum_amount,
				maximum_discount_amount,
				max_uses,
				max_uses_per_customer,
				duration,
				duration_in_months,
				starts_at,
				expires_at,
				applies_to_all_products,
				applies_to_all_prices,
				applies_to_all_customers,
				first_time_customer_only,
				product_ids,
				price_ids,
				customer_ids,
				metadata,
			} = ctx.body;

			try {
				const uniqueProductIds = [...new Set(product_ids ?? [])];
				const uniquePriceIds = [...new Set(price_ids ?? [])];
				const uniqueCustomerIds = [...new Set(customer_ids ?? [])];

				const existingDiscount =
					await ctx.context.internalAdapter.findDiscountByCode(code);

				if (existingDiscount) {
					throw new ApiError(
						`A discount with code '${code}' already exists`,
						"DISCOUNT_CODE_TAKEN",
						409,
					);
				}

				const [matchingProducts, matchingPrices, matchingCustomers] =
					await Promise.all([
						uniqueProductIds.length
							? ctx.context.internalAdapter.findProductsByIds(uniqueProductIds)
							: Promise.resolve([]),

						uniquePriceIds.length
							? ctx.context.internalAdapter.findPricesByIds(uniquePriceIds)
							: Promise.resolve([]),

						uniqueCustomerIds.length
							? ctx.context.internalAdapter.findCustomersByIds(
									uniqueCustomerIds,
								)
							: Promise.resolve([]),
					]);

				const matchingProductIds = new Set(
					matchingProducts.map((product) => product.id),
				);
				const missingProductId = uniqueProductIds.find(
					(productId) => !matchingProductIds.has(productId),
				);

				if (missingProductId) {
					throw new ApiError(
						`Product '${missingProductId}' not found`,
						"PRODUCT_NOT_FOUND",
						404,
					);
				}

				const matchingPriceIds = new Set(
					matchingPrices.map((price) => price.id),
				);
				const missingPriceId = uniquePriceIds.find(
					(priceId) => !matchingPriceIds.has(priceId),
				);

				if (missingPriceId) {
					throw new ApiError(
						`Price '${missingPriceId}' not found`,
						"PRICE_NOT_FOUND",
						404,
					);
				}

				const matchingCustomerIds = new Set(
					matchingCustomers.map((customer) => customer.id),
				);
				const missingCustomerId = uniqueCustomerIds.find(
					(customerId) => !matchingCustomerIds.has(customerId),
				);

				if (missingCustomerId) {
					throw new ApiError(
						`Customer '${missingCustomerId}' not found`,
						"CUSTOMER_NOT_FOUND",
						404,
					);
				}

				const discountAssociations = {
					product_ids: uniqueProductIds,
					price_ids: uniquePriceIds,
					customer_ids: uniqueCustomerIds,
				};

				const { result, event } = await atomicStateChange(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						execute: () => {
							return ctx.context.internalAdapter.createDiscount({
								code,
								name,
								description,
								type,
								value,
								minimum_amount,
								maximum_discount_amount,
								max_uses,
								max_uses_per_customer,
								duration,
								duration_in_months,
								starts_at,
								expires_at,
								applies_to_all_products,
								applies_to_all_prices,
								applies_to_all_customers,
								first_time_customer_only,
								product_ids: discountAssociations.product_ids,
								price_ids: discountAssociations.price_ids,
								customer_ids: discountAssociations.customer_ids,
								metadata,
							});
						},

						event: (discount) => ({
							type: EventsEnum.DISCOUNT_CREATED,
							data: { discount },
							object_type: "discount",
							object_id: discount.id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.DISCOUNT_CREATED,
								discount.id,
							),
						}),

						afterEvent: async ({ result: discount, event }) => {
							await ctx.context.internalAdapter.createAuditLog({
								action: AuditAction.CREATE,
								actor_type: AuditActor.API,
								object_type: "discount",
								object_id: discount.id,
								changes: { after: discount },
								api_version: event.api_version,
								metadata: {
									request_id: ctx.context.requestId,
								},
							});
						},
					},
				);

				await runPostCommitEffects(
					{ context: ctx.context },
					{
						event,
						scope: "discount.create",
						task: async () => {
							emitEvent(ctx.context, {
								type: "discount.created",
								data: buildEventData({
									domain: "discount",
									action: "created",
									resource: result,
									request: getDiscountEventRequestMeta(
										ctx,
										"/discounts",
										startedAt,
										201,
									),
									apiEvent: getDiscountApiEventMeta(event),
									details: {
										associations: discountAssociations,
									},
								}),
							});
						},
					},
				);

				return ctx.json(result, { status: 201 });
			} catch (error) {
				emitDiscountFailure(ctx, {
					type: "discount.create_failed",
					route: "/discounts",
					startedAt,
					error,
					input: {
						code,
						name: name ?? null,
						type,
						value,
						minimum_amount,
						maximum_discount_amount,
						product_ids: product_ids ?? [],
						price_ids: price_ids ?? [],
						customer_ids: customer_ids ?? [],
					},
				});
				throw error;
			}
		},
	);
export const retrieveDiscount = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/discounts/:id",
		{
			method: "GET",
			operationId: "retrieveDiscount",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			metadata: {
				$Infer: {
					body: {},
				},
				openapi: openapi({
					summary: "Retrieve a discount",
					tags: ["Discounts"],
					description:
						"Retrieve a discount by its ID, including its product, price, and customer associations.",
					parameters: [
						{
							name: "id",
							in: "path",
							required: true,
							schema: { type: "string", format: "uuid" },
						},
					],
					responses: {
						"200": {
							description: "Discount retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											id: { type: "string", format: "uuid" },
											object: { type: "string", enum: ["discount"] },
											code: { type: "string" },
											name: { type: "string", nullable: true },
											description: { type: "string", nullable: true },
											type: {
												type: "string",
												enum: ["FIXED_AMOUNT", "PERCENTAGE"],
											},
											value: { type: "integer" },
											minimum_amount: { type: "integer" },
											maximum_discount_amount: { type: "integer" },
											max_uses: { type: "integer", nullable: true },
											max_uses_per_customer: { type: "integer" },
											duration: {
												type: "string",
												enum: ["ONCE", "REPEATING", "FOREVER"],
											},
											duration_in_months: { type: "integer", nullable: true },
											starts_at: { type: "integer", nullable: true },
											expires_at: { type: "integer", nullable: true },
											applies_to_all_products: { type: "boolean" },
											applies_to_all_prices: { type: "boolean" },
											applies_to_all_customers: { type: "boolean" },
											first_time_customer_only: { type: "boolean" },
											active: { type: "boolean" },
											times_redeemed: { type: "integer" },
											product_ids: {
												type: "array",
												items: { type: "string", format: "uuid" },
											},
											price_ids: {
												type: "array",
												items: { type: "string", format: "uuid" },
											},
											customer_ids: {
												type: "array",
												items: { type: "string", format: "uuid" },
											},
											metadata: {
												type: "object",
												additionalProperties: { type: "string" },
											},
											created_at: {
												type: "integer",
												description: "Unix timestamp",
											},
											updated_at: {
												type: "integer",
												nullable: true,
												description: "Unix timestamp",
											},
										},
										required: [
											"id",
											"object",
											"code",
											"type",
											"value",
											"minimum_amount",
											"maximum_discount_amount",
											"max_uses_per_customer",
											"duration",
											"applies_to_all_products",
											"applies_to_all_prices",
											"applies_to_all_customers",
											"first_time_customer_only",
											"active",
											"times_redeemed",
											"created_at",
										],
									},
								},
							},
						},
						"404": {
							description: "Discount not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											error: {
												type: "object",
												properties: {
													type: {
														type: "string",
														enum: ["invalid_request_error"],
													},
													code: {
														type: "string",
														enum: ["DISCOUNT_NOT_FOUND"],
													},
													message: { type: "string" },
													request_id: { type: "string" },
												},
												required: ["type", "code", "message"],
											},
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
			const startedAt = realClock.now().getTime();
			const { id } = ctx.params;

			try {
				const discount = await ctx.context.internalAdapter.findDiscountById(id);

				if (!discount) {
					throw new ApiError(
						`No discount found with id: '${id}'`,
						"DISCOUNT_NOT_FOUND",
						404,
					);
				}

				const [productIds, priceIds, customerIds] = await Promise.all([
					ctx.context.internalAdapter.findDiscountProductIds(id),
					ctx.context.internalAdapter.findDiscountPriceIds(id),
					ctx.context.internalAdapter.findDiscountCustomerIds(id),
				]);

				const result = {
					...discount,
					product_ids: productIds,
					price_ids: priceIds,
					customer_ids: customerIds,
				};

				emitEvent(ctx.context, {
					type: "discount.retrieved",
					data: buildEventData({
						domain: "discount",
						action: "retrieved",
						resource: result,
						request: getDiscountEventRequestMeta(
							ctx,
							"/discounts/:id",
							startedAt,
							200,
						),
					}),
				});

				return ctx.json(result, { status: 200 });
			} catch (error) {
				emitDiscountFailure(ctx, {
					type: "discount.retrieve_failed",
					route: "/discounts/:id",
					startedAt,
					error,
					discountId: id,
				});
				throw error;
			}
		},
	);
export const updateDiscount = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/discounts/:id",
		{
			method: "POST",
			operationId: "updateDiscount",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			body: discountUpdateRequestSchema,
			metadata: {
				$Infer: {
					body: {} as DiscountUpdateRequest,
				},
				openapi: openapi({
					summary: "Update a discount",
					tags: ["Discounts"],
					description:
						"Update an existing discount. Only name, description, active status, and metadata can be modified.",
					parameters: [
						{
							name: "id",
							in: "path",
							required: true,
							schema: { type: "string", format: "uuid" },
						},
					],
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										name: {
											type: "string",
											maxLength: 255,
											description: "Human-readable name for the discount.",
										},
										description: {
											type: "string",
											nullable: true,
											description: "Optional description. Pass null to clear.",
										},
										active: {
											type: "boolean",
											description:
												"Whether the discount is currently active and can be redeemed.",
										},
										metadata: {
											type: "object",
											additionalProperties: { type: "string" },
											description:
												"Arbitrary key-value pairs. Replaces existing metadata entirely.",
										},
									},
								},
							},
						},
					},
					responses: {
						"200": {
							description: "Discount updated successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											id: { type: "string", format: "uuid" },
											object: { type: "string", enum: ["discount"] },
											code: { type: "string" },
											name: { type: "string", nullable: true },
											description: { type: "string", nullable: true },
											type: {
												type: "string",
												enum: ["FIXED_AMOUNT", "PERCENTAGE"],
											},
											value: { type: "integer" },
											minimum_amount: { type: "integer" },
											maximum_discount_amount: { type: "integer" },
											max_uses: { type: "integer", nullable: true },
											max_uses_per_customer: { type: "integer" },
											duration: {
												type: "string",
												enum: ["ONCE", "REPEATING", "FOREVER"],
											},
											duration_in_months: { type: "integer", nullable: true },
											starts_at: { type: "integer", nullable: true },
											expires_at: { type: "integer", nullable: true },
											applies_to_all_products: { type: "boolean" },
											applies_to_all_prices: { type: "boolean" },
											applies_to_all_customers: { type: "boolean" },
											first_time_customer_only: { type: "boolean" },
											active: { type: "boolean" },
											times_redeemed: { type: "integer" },
											metadata: {
												type: "object",
												additionalProperties: { type: "string" },
											},
											created_at: {
												type: "integer",
												description: "Unix timestamp",
											},
											updated_at: {
												type: "integer",
												nullable: true,
												description: "Unix timestamp",
											},
										},
										required: [
											"id",
											"object",
											"code",
											"type",
											"value",
											"minimum_amount",
											"maximum_discount_amount",
											"max_uses_per_customer",
											"duration",
											"applies_to_all_products",
											"applies_to_all_prices",
											"applies_to_all_customers",
											"first_time_customer_only",
											"active",
											"times_redeemed",
											"created_at",
										],
									},
								},
							},
						},
						"404": {
							description: "Discount not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											error: {
												type: "object",
												properties: {
													type: {
														type: "string",
														enum: ["invalid_request_error"],
													},
													code: {
														type: "string",
														enum: ["DISCOUNT_NOT_FOUND"],
													},
													message: { type: "string" },
													request_id: { type: "string" },
												},
												required: ["type", "code", "message"],
											},
										},
									},
								},
							},
						},
						"422": {
							description: "Validation failed",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											error: {
												type: "object",
												properties: {
													type: {
														type: "string",
														enum: ["validation_error"],
													},
													code: { type: "string" },
													message: { type: "string" },
													param: { type: "string" },
													request_id: { type: "string" },
												},
												required: ["type", "code", "message"],
											},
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
			const startedAt = realClock.now().getTime();
			const { id } = ctx.params;
			const { name, description, active, metadata } = ctx.body;

			try {
				const existing = await ctx.context.internalAdapter.findDiscountById(id);

				if (!existing) {
					throw new ApiError(
						`No discount found with id: '${id}'`,
						"DISCOUNT_NOT_FOUND",
						404,
					);
				}

				const previous_attributes: Record<string, unknown> = {};
				if (name !== undefined && name !== existing.name)
					previous_attributes.name = existing.name;
				if (description !== undefined && description !== existing.description)
					previous_attributes.description = existing.description;
				if (active !== undefined && active !== existing.active)
					previous_attributes.active = existing.active;
				if (metadata !== undefined)
					previous_attributes.metadata = existing.metadata;

				const { result, event } = await atomicStateChange(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						execute: () => {
							return ctx.context.internalAdapter.updateDiscount(id, {
								name,
								description,
								active,
								metadata,
							});
						},

						event: (discount) => ({
							type: EventsEnum.DISCOUNT_UPDATED,
							data: { discount, previous_attributes },
							object_type: "discount",
							object_id: discount.id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.DISCOUNT_UPDATED,
								discount.id,
							),
						}),
						afterEvent: async ({ result: discount, event }) => {
							await ctx.context.internalAdapter.createAuditLog({
								action: AuditAction.UPDATE,
								actor_type: AuditActor.API,
								object_type: "discount",
								object_id: discount.id,
								changes: {
									before: previous_attributes,
									after: discount,
								},
								api_version: event.api_version,
								metadata: {
									request_id: ctx.context.requestId,
								},
							});
						},
					},
				);

				await runPostCommitEffects(
					{ context: ctx.context },
					{
						event,
						scope: "discount.update",
						task: async () => {
							emitEvent(ctx.context, {
								type: "discount.updated",
								data: buildEventData({
									domain: "discount",
									action: "updated",
									resource: result,
									request: getDiscountEventRequestMeta(
										ctx,
										"/discounts/:id",
										startedAt,
										200,
									),
									apiEvent: getDiscountApiEventMeta(event),
									details: {
										previousAttributes: previous_attributes,
									},
								}),
							});
						},
					},
				);
				return ctx.json(result, { status: 200 });
			} catch (error) {
				emitDiscountFailure(ctx, {
					type: "discount.update_failed",
					route: "/discounts/:id",
					startedAt,
					error,
					discountId: id,
					input: {
						name: name ?? null,
						description: description ?? null,
						active: active ?? null,
						metadata: metadata ?? null,
					},
				});
				throw error;
			}
		},
	);
export const deleteDiscount = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/discounts/:id",
		{
			method: "DELETE",
			operationId: "deleteDiscount",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.delete],
			metadata: {
				$Infer: {
					body: {},
				},
				openapi: openapi({
					summary: "Delete a discount",
					tags: ["Discounts"],
					description:
						"Delete a discount. Existing redemptions are preserved for audit purposes but the discount can no longer be applied.",
					parameters: [
						{
							name: "id",
							in: "path",
							required: true,
							schema: { type: "string", format: "uuid" },
						},
					],
					responses: {
						"200": {
							description: "Discount deleted successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											id: { type: "string", format: "uuid" },
											object: { type: "string", enum: ["discount"] },
											deleted: { type: "boolean", enum: [true] },
										},
										required: ["id", "object", "deleted"],
									},
								},
							},
						},
						"404": {
							description: "Discount not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											error: {
												type: "object",
												properties: {
													type: {
														type: "string",
														enum: ["invalid_request_error"],
													},
													code: {
														type: "string",
														enum: ["DISCOUNT_NOT_FOUND"],
													},
													message: { type: "string" },
													request_id: { type: "string" },
												},
												required: ["type", "code", "message"],
											},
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
			const startedAt = realClock.now().getTime();
			const { id } = ctx.params;

			try {
				const existing = await ctx.context.internalAdapter.findDiscountById(id);
				if (!existing) {
					throw new ApiError(
						`No discount found with id: '${id}'`,
						"DISCOUNT_NOT_FOUND",
						404,
					);
				}

				const { result, event } = await atomicStateChange(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						execute: async () => {
							const [productIds, priceIds, customerIds] = await Promise.all([
								ctx.context.internalAdapter.findDiscountProductIds(id),
								ctx.context.internalAdapter.findDiscountPriceIds(id),
								ctx.context.internalAdapter.findDiscountCustomerIds(id),
							]);

							await Promise.all([
								productIds.length > 0
									? ctx.context.internalAdapter.removeDiscountProducts(
											id,
											productIds,
										)
									: Promise.resolve(),
								priceIds.length > 0
									? ctx.context.internalAdapter.removeDiscountPrices(
											id,
											priceIds,
										)
									: Promise.resolve(),
								customerIds.length > 0
									? ctx.context.internalAdapter.removeDiscountCustomers(
											id,
											customerIds,
										)
									: Promise.resolve(),
							]);

							return ctx.context.internalAdapter.deleteDiscount(id);
						},

						event: () => ({
							type: EventsEnum.DISCOUNT_DELETED,
							data: {
								discount: {
									id,
									object: "discount" as const,
									deleted: true as const,
								},
							},
							object_type: "discount",
							object_id: id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.DISCOUNT_DELETED,
								id,
							),
						}),
						afterEvent: async ({ event }) => {
							await ctx.context.internalAdapter.createAuditLog({
								action: AuditAction.DELETE,
								actor_type: AuditActor.API,
								object_type: "discount",
								object_id: id,
								changes: { before: existing },
								api_version: event.api_version,
								metadata: {
									request_id: ctx.context.requestId,
								},
							});
						},
					},
				);

				await runPostCommitEffects(
					{ context: ctx.context },
					{
						event,
						scope: "discount.delete",
						task: async () => {
							emitEvent(ctx.context, {
								type: "discount.deleted",
								data: buildEventData({
									domain: "discount",
									action: "deleted",
									resource: existing,
									request: getDiscountEventRequestMeta(
										ctx,
										"/discounts/:id",
										startedAt,
										200,
									),
									apiEvent: getDiscountApiEventMeta(event),
									related: {
										deletion: result,
									},
								}),
							});
						},
					},
				);

				return ctx.json(result, { status: 200 });
			} catch (error) {
				emitDiscountFailure(ctx, {
					type: "discount.delete_failed",
					route: "/discounts/:id",
					startedAt,
					error,
					discountId: id,
				});
				throw error;
			}
		},
	);
export const listDiscounts = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/discounts",
		{
			method: "GET",
			operationId: "listDiscounts",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: discountListRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "List discounts",
					tags: ["Discounts"],
					description:
						"List all discounts, with optional filtering and cursor-based pagination.",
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
							schema: { type: "string", format: "uuid" },
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: { type: "string", format: "uuid" },
							description: endingBeforeDescription,
						},
						{
							name: "code",
							in: "query",
							required: false,
							schema: {
								type: "string",
								description: "Filter by exact discount code.",
							},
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
							description: "A paginated list of discounts",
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
													type: "object",
													properties: {
														id: { type: "string", format: "uuid" },
														object: {
															type: "string",
															enum: ["discount"],
														},
														code: { type: "string" },
														name: { type: "string", nullable: true },
														description: { type: "string", nullable: true },
														type: {
															type: "string",
															enum: ["FIXED_AMOUNT", "PERCENTAGE"],
														},
														value: { type: "integer" },
														minimum_amount: { type: "integer" },
														maximum_discount_amount: { type: "integer" },
														max_uses: { type: "integer", nullable: true },
														max_uses_per_customer: { type: "integer" },
														duration: {
															type: "string",
															enum: ["ONCE", "REPEATING", "FOREVER"],
														},
														duration_in_months: {
															type: "integer",
															nullable: true,
														},
														starts_at: { type: "integer", nullable: true },
														expires_at: { type: "integer", nullable: true },
														applies_to_all_products: { type: "boolean" },
														applies_to_all_prices: { type: "boolean" },
														applies_to_all_customers: { type: "boolean" },
														first_time_customer_only: { type: "boolean" },
														active: { type: "boolean" },
														times_redeemed: { type: "integer" },
														metadata: {
															type: "object",
															additionalProperties: { type: "string" },
														},
														created_at: {
															type: "integer",
															description: "Unix timestamp",
														},
														updated_at: {
															type: "integer",
															nullable: true,
															description: "Unix timestamp",
														},
													},
													required: [
														"id",
														"object",
														"code",
														"type",
														"value",
														"minimum_amount",
														"maximum_discount_amount",
														"max_uses_per_customer",
														"duration",
														"applies_to_all_products",
														"applies_to_all_prices",
														"applies_to_all_customers",
														"first_time_customer_only",
														"active",
														"times_redeemed",
														"created_at",
													],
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
							description: "Invalid query parameters",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											error: {
												type: "object",
												properties: {
													type: {
														type: "string",
														enum: ["invalid_request_error"],
													},
													code: {
														type: "string",
														enum: ["MUTUALLY_EXCLUSIVE_PARAMS"],
													},
													message: { type: "string" },
													request_id: { type: "string" },
												},
												required: ["type", "code", "message"],
											},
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
			const startedAt = realClock.now().getTime();
			const { limit, starting_after, ending_before, code, active } = ctx.query;

			try {
				if (starting_after && ending_before) {
					throw new ApiError(
						"starting_after and ending_before are mutually exclusive. Use one or the other.",
						"MUTUALLY_EXCLUSIVE_PARAMS",
						400,
					);
				}

				const discounts = await ctx.context.internalAdapter.listDiscounts(
					limit,
					starting_after,
					ending_before,
					{ code, active },
				);

				emitEvent(ctx.context, {
					type: "discount.listed",
					data: buildEventData({
						domain: "discount",
						action: "listed",
						resource: discounts,
						request: getDiscountEventRequestMeta(
							ctx,
							"/discounts",
							startedAt,
							200,
						),
						details: {
							summary: {
								count: discounts.data.length,
								hasMore: discounts.has_more,
							},
							query: {
								limit: limit ?? null,
								starting_after: starting_after ?? null,
								ending_before: ending_before ?? null,
								code: code ?? null,
								active: active ?? null,
							},
						},
					}),
				});

				return ctx.json(discounts, { status: 200 });
			} catch (error) {
				emitDiscountFailure(ctx, {
					type: "discount.list_failed",
					route: "/discounts",
					startedAt,
					error,
					input: {
						limit: limit ?? null,
						starting_after: starting_after ?? null,
						ending_before: ending_before ?? null,
						code: code ?? null,
						active: active ?? null,
					},
				});
				throw error;
			}
		},
	);
