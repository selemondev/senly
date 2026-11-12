import { isDeepStrictEqual } from "node:util";

import { ApiError } from "@senly/errors";
import {
	AuditAction,
	AuditActor,
	EventsEnum,
	PaymentProviders,
	Providers,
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
import { violatesConstraint } from "@/core/idempotency";
import { maskPhoneNumber } from "@/core/payments/progress-events";
import type {
	PaymentMethodAttachRequest,
	PaymentMethodCreateRequest,
	PaymentMethodListRequest,
	PaymentMethodResponse,
	PaymentMethodUpdateRequest,
} from "@/core/schemas";
import {
	paymentMethodAttachRequestSchema,
	paymentMethodCreateRequestSchema,
	paymentMethodListRequestSchema,
	paymentMethodRetrieveRequestSchema,
	paymentMethodUpdateRequestSchema,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

const paymentMethodProviderEnum = Object.values(Providers) as [
	string,
	...string[],
];

const toPaymentMethodProvider = (
	value: string | undefined,
): Providers | undefined =>
	value && paymentMethodProviderEnum.includes(value)
		? (value as Providers)
		: undefined;

const paymentMethodResponseOpenApiSchema: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		id: publicIdOpenApi("pm"),
		object: { type: "string", enum: ["payment_method"] },
		customer_id: publicIdOpenApi("cus", { nullable: true }),
		phone_number: { type: "string" },
		provider: { type: "string", enum: paymentMethodProviderEnum },
		is_default: { type: "boolean" },
		last_used_at: { type: "integer", nullable: true },
		deleted: { type: "boolean" },
		deleted_at: { type: "integer", nullable: true },
		metadata: {
			type: "object",
			nullable: true,
			additionalProperties: { type: "string" },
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
		"customer_id",
		"phone_number",
		"provider",
		"is_default",
		"last_used_at",
		"deleted",
		"deleted_at",
		"metadata",
		"created_at",
		"updated_at",
	],
};

const paymentMethodDeleteResponseOpenApiSchema: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		id: publicIdOpenApi("pm"),
		object: { type: "string", enum: ["payment_method"] },
		deleted: { type: "boolean", enum: [true] },
	},
	required: ["id", "object", "deleted"],
};

const paymentMethodListResponseOpenApiSchema: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		object: { type: "string", enum: ["list"] },
		data: {
			type: "array",
			items: paymentMethodResponseOpenApiSchema,
		},
		has_more: { type: "boolean" },
		url: { type: "string" },
	},
	required: ["object", "data", "has_more", "url"],
};

type PaymentMethodRouteContext = {
	context: PaymentContext & { requestId?: string };
	request?: Request;
};

const getPaymentMethodRequestMeta = (
	ctx: PaymentMethodRouteContext,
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

const getPaymentMethodApiEventMeta = (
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

const mapPaymentMethodUniqueViolation = (cause: unknown): ApiError | null => {
	if (violatesConstraint(cause, "payment_method_customer_phone_idx")) {
		return new ApiError(
			"A payment method with this phone number already exists for this customer",
			"PAYMENT_METHOD_ALREADY_EXISTS",
			409,
		);
	}
	if (violatesConstraint(cause, "payment_method_single_default_idx")) {
		return new ApiError(
			"This customer already has a default payment method",
			"PAYMENT_METHOD_DEFAULT_CONFLICT",
			409,
		);
	}
	return null;
};

const emitPaymentMethodFailure = (
	ctx: PaymentMethodRouteContext,
	options: {
		type: string;
		route: string;
		startedAt: number;
		error: unknown;
		paymentMethodId?: string | null;
		input?: Record<string, unknown>;
	},
) => {
	const errorMeta = getErrorMeta(options.error);

	emitEvent(ctx.context, {
		type: options.type,
		data: buildEventData({
			domain: "payment_method",
			action: options.type.replace(/^payment_method\./, ""),
			outcome: "failed",
			resource: options.paymentMethodId
				? { id: options.paymentMethodId }
				: null,
			request: getPaymentMethodRequestMeta(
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

export const createPaymentMethod = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payment_methods",
		{
			method: "POST",
			operationId: "createPaymentMethod",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: paymentMethodCreateRequestSchema,
			metadata: {
				$Infer: {
					body: {} as PaymentMethodCreateRequest,
				},
				openapi: openapi({
					summary: "Create a payment method",
					tags: ["Payment Methods"],
					description:
						"Create a new payment method and attach it to a customer. " +
						"Payment methods are created attached; use the attach endpoint to re-attach a previously detached payment method. " +
						"Currently supports Daraja phone-number payments.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										customer_id: publicIdOpenApi("cus", {
											description:
												"The customer to attach this payment method to.",
										}),
										phone_number: {
											type: "string",
											pattern: "^\\+254\\d{9}$",
											description:
												"Kenyan phone number in E.164 format (e.g. +254712345678).",
										},
										provider: {
											type: "string",
											enum: paymentMethodProviderEnum,
											default: PaymentProviders.DARAJA,
										},
										metadata: {
											type: "object",
											additionalProperties: { type: "string" },
										},
									},
									required: ["customer_id", "phone_number"],
								},
							},
						},
					},
					responses: {
						"201": {
							description: "Payment method created successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: paymentMethodResponseOpenApiSchema,
								},
							},
						},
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
						"409": {
							description: "Conflicts with the current state",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PAYMENT_METHOD_ALREADY_EXISTS",
										"PAYMENT_METHOD_DEFAULT_CONFLICT",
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
			const route = "/payment_methods";

			try {
				const { customer_id, phone_number, provider, metadata } = ctx.body;

				const customer =
					await ctx.context.internalAdapter.findCustomerById(customer_id);

				if (!customer) {
					throw new ApiError(
						`No customer found with id: '${customer_id}'`,
						"CUSTOMER_NOT_FOUND",
						404,
					);
				}

				const existing =
					await ctx.context.internalAdapter.findPaymentMethodByCustomerPhone(
						customer_id,
						phone_number,
					);

				if (existing) {
					throw new ApiError(
						`A payment method with phone number '${maskPhoneNumber(phone_number)}' already exists for this customer`,
						"PAYMENT_METHOD_ALREADY_EXISTS",
						409,
						{ payment_method_id: existing.id },
					);
				}

				const { result, event } =
					await atomicStateChange<PaymentMethodResponse>(
						ctx.context.adapter,
						ctx.context.internalAdapter,
						{
							execute: () =>
								ctx.context.internalAdapter.createPaymentMethod({
									customer_id,
									phone_number,
									provider,
									metadata,
								}),
							event: (paymentMethod) => ({
								type: EventsEnum.PAYMENT_METHOD_CREATED,
								data: { payment_method: paymentMethod },
								object_type: "payment_method",
								object_id: paymentMethod.id,
								api_version: ctx.context.version,
								request_id: ctx.context.requestId,
								idempotency_key: generateEventIdempotencyKey(
									EventsEnum.PAYMENT_METHOD_CREATED,
									paymentMethod.id,
								),
							}),
							afterEvent: async ({ result: paymentMethod, event }) => {
								await ctx.context.internalAdapter.createAuditLog({
									action: AuditAction.CREATE,
									actor_type: AuditActor.API,
									object_type: "payment_method",
									object_id: paymentMethod.id,
									changes: { after: paymentMethod },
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
					scope: "payment_method.create",
					task: async () => {
						emitEvent(ctx.context, {
							type: "payment_method.created",
							data: buildEventData({
								domain: "payment_method",
								action: "created",
								resource: result,
								request: getPaymentMethodRequestMeta(
									ctx,
									route,
									startedAt,
									201,
								),
								apiEvent: getPaymentMethodApiEventMeta(event),
								related: {
									customer: { id: customer.id, email: customer.email },
								},
							}),
						});
					},
				});

				return ctx.json(result, { status: 201 });
			} catch (error) {
				const mapped = mapPaymentMethodUniqueViolation(error);
				const finalError = mapped ?? error;
				emitPaymentMethodFailure(ctx, {
					type: "payment_method.create_failed",
					route,
					startedAt,
					error: finalError,
					input: ctx.body,
				});
				throw finalError;
			}
		},
	);

export const retrievePaymentMethod = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payment_methods/:id",
		{
			method: "GET",
			operationId: "retrievePaymentMethod",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: paymentMethodRetrieveRequestSchema,
			metadata: {
				$Infer: {
					body: {},
				},
				openapi: openapi({
					summary: "Retrieve a payment method",
					tags: ["Payment Methods"],
					description: "Retrieve a payment method by its ID.",
					responses: {
						"200": {
							description: "Payment method retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: paymentMethodResponseOpenApiSchema,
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
							description: "Payment method not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PAYMENT_METHOD_NOT_FOUND",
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
			const route = "/payment_methods/:id";

			try {
				const { id } = ctx.params;
				const paymentMethod =
					await ctx.context.internalAdapter.findPaymentMethodById(id);

				if (!paymentMethod) {
					throw new ApiError(
						`No payment method found with id: '${id}'`,
						"PAYMENT_METHOD_NOT_FOUND",
						404,
					);
				}

				emitEvent(ctx.context, {
					type: "payment_method.retrieved",
					data: buildEventData({
						domain: "payment_method",
						action: "retrieved",
						resource: paymentMethod,
						request: getPaymentMethodRequestMeta(ctx, route, startedAt, 200),
					}),
				});

				return ctx.json(paymentMethod, { status: 200 });
			} catch (error) {
				emitPaymentMethodFailure(ctx, {
					type: "payment_method.retrieve_failed",
					route,
					startedAt,
					error,
					paymentMethodId: ctx.params.id,
				});
				throw error;
			}
		},
	);

class UnchangedPaymentMethod extends Error {
	constructor(readonly paymentMethod: PaymentMethodResponse) {
		super();
	}
}

export const updatePaymentMethod = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payment_methods/:id",
		{
			method: "PUT",
			operationId: "updatePaymentMethod",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: paymentMethodRetrieveRequestSchema,
			body: paymentMethodUpdateRequestSchema,
			metadata: {
				$Infer: {
					body: {} as PaymentMethodUpdateRequest,
				},
				openapi: openapi({
					summary: "Update a payment method",
					tags: ["Payment Methods"],
					description:
						"Update a payment method. Only metadata can be modified.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										metadata: {
											type: "object",
											additionalProperties: { type: "string" },
										},
									},
								},
							},
						},
					},
					responses: {
						"200": {
							description: "Payment method updated successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: paymentMethodResponseOpenApiSchema,
								},
							},
						},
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
							description: "Payment method not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PAYMENT_METHOD_NOT_FOUND",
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
			const route = "/payment_methods/:id";

			try {
				const { id } = ctx.params;
				const { metadata } = ctx.body;

				const existing =
					await ctx.context.internalAdapter.findPaymentMethodById(id);

				if (!existing) {
					throw new ApiError(
						`No payment method found with id: '${id}'`,
						"PAYMENT_METHOD_NOT_FOUND",
						404,
					);
				}

				const previousAttributes: Record<string, unknown> = {};

				if (metadata !== undefined) {
					previousAttributes.metadata = existing.metadata;
				}

				const { result, event } =
					await atomicStateChange<PaymentMethodResponse>(
						ctx.context.adapter,
						ctx.context.internalAdapter,
						{
							execute: async () => {
								const current =
									await ctx.context.internalAdapter.findPaymentMethodById(id);
								if (
									current &&
									(metadata === undefined ||
										isDeepStrictEqual(metadata, current.metadata))
								) {
									throw new UnchangedPaymentMethod(current);
								}
								return ctx.context.internalAdapter.updatePaymentMethod(id, {
									metadata,
								});
							},
							event: (paymentMethod) => ({
								type: EventsEnum.PAYMENT_METHOD_UPDATED,
								data: {
									payment_method: paymentMethod,
									previous_attributes: previousAttributes,
								},
								object_type: "payment_method",
								object_id: paymentMethod.id,
								api_version: ctx.context.version,
								request_id: ctx.context.requestId,
								idempotency_key: generateEventIdempotencyKey(
									EventsEnum.PAYMENT_METHOD_UPDATED,
									paymentMethod.id,
								),
							}),
							afterEvent: async ({ result: paymentMethod, event }) => {
								await ctx.context.internalAdapter.createAuditLog({
									action: AuditAction.UPDATE,
									actor_type: AuditActor.API,
									object_type: "payment_method",
									object_id: paymentMethod.id,
									changes: { before: previousAttributes, after: paymentMethod },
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
					scope: "payment_method.update",
					task: async () => {
						emitEvent(ctx.context, {
							type: "payment_method.updated",
							data: buildEventData({
								domain: "payment_method",
								action: "updated",
								resource: result,
								request: getPaymentMethodRequestMeta(
									ctx,
									route,
									startedAt,
									200,
								),
								apiEvent: getPaymentMethodApiEventMeta(event),
								details: {
									previousAttributes,
								},
							}),
						});
					},
				});

				return ctx.json(result, { status: 200 });
			} catch (error) {
				if (error instanceof UnchangedPaymentMethod) {
					return ctx.json(error.paymentMethod, { status: 200 });
				}
				emitPaymentMethodFailure(ctx, {
					type: "payment_method.update_failed",
					route,
					startedAt,
					error,
					paymentMethodId: ctx.params.id,
					input: ctx.body,
				});
				throw error;
			}
		},
	);

export const attachPaymentMethod = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payment_methods/:id/attach",
		{
			method: "POST",
			operationId: "attachPaymentMethod",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: paymentMethodRetrieveRequestSchema,
			body: paymentMethodAttachRequestSchema,
			metadata: {
				$Infer: {
					body: {} as PaymentMethodAttachRequest,
				},
				openapi: openapi({
					summary: "Attach a payment method",
					tags: ["Payment Methods"],
					description:
						"Attach a payment method to a customer. " +
						"This is intended for re-attaching a previously detached payment method. " +
						"The payment method must first be detached from any existing customer.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										customer_id: publicIdOpenApi("cus", {
											description:
												"The customer to attach this payment method to.",
										}),
									},
									required: ["customer_id"],
								},
							},
						},
					},
					responses: {
						"200": {
							description: "Payment method attached successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: paymentMethodResponseOpenApiSchema,
								},
							},
						},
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
							description: "Resource not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"CUSTOMER_NOT_FOUND",
										"PAYMENT_METHOD_NOT_FOUND",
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
										"PAYMENT_METHOD_ALREADY_ATTACHED",
										"PAYMENT_METHOD_ALREADY_EXISTS",
										"PAYMENT_METHOD_DEFAULT_CONFLICT",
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
			const route = "/payment_methods/:id/attach";

			try {
				const { id } = ctx.params;
				const { customer_id } = ctx.body;

				const existing =
					await ctx.context.internalAdapter.findPaymentMethodById(id);

				if (!existing) {
					throw new ApiError(
						`No payment method found with id: '${id}'`,
						"PAYMENT_METHOD_NOT_FOUND",
						404,
					);
				}

				if (existing.customer_id === customer_id) {
					throw new ApiError(
						`Payment method '${id}' is already attached to customer '${customer_id}'`,
						"PAYMENT_METHOD_ALREADY_ATTACHED",
						409,
						{ customer_id: existing.customer_id },
					);
				}

				if (existing.customer_id) {
					throw new ApiError(
						`Payment method '${id}' must be detached before it can be attached to another customer`,
						"PAYMENT_METHOD_ALREADY_ATTACHED",
						409,
						{ customer_id: existing.customer_id },
					);
				}

				const customer =
					await ctx.context.internalAdapter.findCustomerById(customer_id);

				if (!customer) {
					throw new ApiError(
						`No customer found with id: '${customer_id}'`,
						"CUSTOMER_NOT_FOUND",
						404,
					);
				}

				const duplicate =
					await ctx.context.internalAdapter.findPaymentMethodByCustomerPhone(
						customer_id,
						existing.phone_number,
					);

				if (duplicate) {
					throw new ApiError(
						`Customer '${customer_id}' already has a payment method with phone number '${maskPhoneNumber(existing.phone_number)}'`,
						"PAYMENT_METHOD_ALREADY_EXISTS",
						409,
						{ payment_method_id: duplicate.id },
					);
				}

				const { result, event } =
					await atomicStateChange<PaymentMethodResponse>(
						ctx.context.adapter,
						ctx.context.internalAdapter,
						{
							execute: () =>
								ctx.context.internalAdapter.attachPaymentMethod(id, {
									customer_id,
								}),
							event: (paymentMethod) => ({
								type: EventsEnum.PAYMENT_METHOD_ATTACHED,
								data: { payment_method: paymentMethod },
								object_type: "payment_method",
								object_id: paymentMethod.id,
								api_version: ctx.context.version,
								request_id: ctx.context.requestId,
								idempotency_key: generateEventIdempotencyKey(
									EventsEnum.PAYMENT_METHOD_ATTACHED,
									paymentMethod.id,
								),
							}),
							afterEvent: async ({ result: paymentMethod, event }) => {
								await ctx.context.internalAdapter.createAuditLog({
									action: AuditAction.UPDATE,
									actor_type: AuditActor.API,
									object_type: "payment_method",
									object_id: paymentMethod.id,
									changes: {
										before: { customer_id: existing.customer_id },
										after: { customer_id: paymentMethod.customer_id },
									},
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
					scope: "payment_method.attach",
					task: async () => {
						emitEvent(ctx.context, {
							type: "payment_method.attached",
							data: buildEventData({
								domain: "payment_method",
								action: "attached",
								resource: result,
								request: getPaymentMethodRequestMeta(
									ctx,
									route,
									startedAt,
									200,
								),
								apiEvent: getPaymentMethodApiEventMeta(event),
								related: {
									previousCustomerId: existing.customer_id,
									customer: { id: customer.id, email: customer.email },
								},
							}),
						});
					},
				});

				return ctx.json(result, { status: 200 });
			} catch (error) {
				const conflict =
					error instanceof Error &&
					error.message.includes("PAYMENT_METHOD_NOT_ATTACHABLE")
						? new ApiError(
								`Payment method '${ctx.params.id}' is no longer available for attachment`,
								"PAYMENT_METHOD_ALREADY_ATTACHED",
								409,
							)
						: null;
				const finalError =
					conflict ?? mapPaymentMethodUniqueViolation(error) ?? error;
				emitPaymentMethodFailure(ctx, {
					type: "payment_method.attach_failed",
					route,
					startedAt,
					error: finalError,
					paymentMethodId: ctx.params.id,
					input: ctx.body,
				});
				throw finalError;
			}
		},
	);

export const detachPaymentMethod = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payment_methods/:id/detach",
		{
			method: "POST",
			operationId: "detachPaymentMethod",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: paymentMethodRetrieveRequestSchema,
			metadata: {
				$Infer: {
					body: {},
				},
				openapi: openapi({
					summary: "Detach a payment method",
					tags: ["Payment Methods"],
					description:
						"Detach a payment method from its customer. The payment method still exists but is no longer associated with any customer. Cannot detach if it's the default payment method on an active subscription.",
					responses: {
						"200": {
							description: "Payment method detached successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: paymentMethodResponseOpenApiSchema,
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
							description: "Payment method not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PAYMENT_METHOD_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"The payment method is already detached, or an active subscription charges it",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PAYMENT_METHOD_CHANGED",
										"PAYMENT_METHOD_ALREADY_DETACHED",
										"PAYMENT_METHOD_IN_USE",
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
			const route = "/payment_methods/:id/detach";

			try {
				const { id } = ctx.params;

				const existing =
					await ctx.context.internalAdapter.findPaymentMethodById(id);

				if (!existing) {
					throw new ApiError(
						`No payment method found with id: '${id}'`,
						"PAYMENT_METHOD_NOT_FOUND",
						404,
					);
				}

				const customerId = existing.customer_id;
				if (!customerId) {
					throw new ApiError(
						`Payment method '${id}' is already detached`,
						"PAYMENT_METHOD_ALREADY_DETACHED",
						409,
						{ customer_id: null },
					);
				}

				const subscriptions =
					await ctx.context.internalAdapter.findSubscriptionsByCustomer(
						customerId,
						SubscriptionStatus.ACTIVE,
					);

				const inUse = subscriptions.find((sub) => sub.payment_method_id === id);

				if (inUse) {
					throw new ApiError(
						`Payment method '${id}' is the default payment method on an active subscription and cannot be detached`,
						"PAYMENT_METHOD_IN_USE",
						409,
						{ subscription_id: inUse.id },
					);
				}

				const { result, event } =
					await atomicStateChange<PaymentMethodResponse>(
						ctx.context.adapter,
						ctx.context.internalAdapter,
						{
							execute: () =>
								ctx.context.internalAdapter.detachPaymentMethod(id, customerId),
							event: (paymentMethod) => ({
								type: EventsEnum.PAYMENT_METHOD_DETACHED,
								data: { payment_method: paymentMethod },
								object_type: "payment_method",
								object_id: paymentMethod.id,
								api_version: ctx.context.version,
								request_id: ctx.context.requestId,
								idempotency_key: generateEventIdempotencyKey(
									EventsEnum.PAYMENT_METHOD_DETACHED,
									paymentMethod.id,
								),
							}),
							afterEvent: async ({ result: paymentMethod, event }) => {
								await ctx.context.internalAdapter.createAuditLog({
									action: AuditAction.UPDATE,
									actor_type: AuditActor.API,
									object_type: "payment_method",
									object_id: paymentMethod.id,
									changes: {
										before: {
											customer_id: existing.customer_id,
											is_default: existing.is_default,
										},
										after: {
											customer_id: paymentMethod.customer_id,
											is_default: paymentMethod.is_default,
										},
									},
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
					scope: "payment_method.detach",
					task: async () => {
						emitEvent(ctx.context, {
							type: "payment_method.detached",
							data: buildEventData({
								domain: "payment_method",
								action: "detached",
								resource: result,
								request: getPaymentMethodRequestMeta(
									ctx,
									route,
									startedAt,
									200,
								),
								apiEvent: getPaymentMethodApiEventMeta(event),
								related: {
									customer: existing.customer_id
										? { id: existing.customer_id }
										: null,
								},
							}),
						});
					},
				});

				return ctx.json(result, { status: 200 });
			} catch (error) {
				emitPaymentMethodFailure(ctx, {
					type: "payment_method.detach_failed",
					route,
					startedAt,
					error,
					paymentMethodId: ctx.params.id,
				});
				throw error;
			}
		},
	);

export const deletePaymentMethod = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payment_methods/:id",
		{
			method: "DELETE",
			operationId: "deletePaymentMethod",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.delete],
			params: paymentMethodRetrieveRequestSchema,
			metadata: {
				$Infer: {
					body: {},
				},
				openapi: openapi({
					summary: "Delete a payment method",
					tags: ["Payment Methods"],
					description:
						"Permanently delete a payment method. Must be detached first. Cannot delete if referenced by active subscriptions.",
					responses: {
						"200": {
							description: "Payment method deleted successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: paymentMethodDeleteResponseOpenApiSchema,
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
							description: "Payment method not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PAYMENT_METHOD_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"The payment method was attached to a customer or deleted during the request",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"PAYMENT_METHOD_CHANGED",
										"PAYMENT_METHOD_IN_USE",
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
			const route = "/payment_methods/:id";

			try {
				const { id } = ctx.params;
				const existing =
					await ctx.context.internalAdapter.findPaymentMethodById(id);

				if (!existing) {
					throw new ApiError(
						`No payment method found with id: '${id}'`,
						"PAYMENT_METHOD_NOT_FOUND",
						404,
					);
				}

				if (existing.customer_id) {
					throw new ApiError(
						`Payment method '${id}' must be detached before it can be deleted`,
						"PAYMENT_METHOD_IN_USE",
						409,
						{ customer_id: existing.customer_id },
					);
				}

				const activeSubscriptions =
					await ctx.context.internalAdapter.findSubscriptionsByPaymentMethod(
						id,
						SubscriptionStatus.ACTIVE,
					);

				if (activeSubscriptions.length > 0) {
					throw new ApiError(
						`Payment method '${id}' is referenced by an active subscription and cannot be deleted`,
						"PAYMENT_METHOD_IN_USE",
						409,
						{ subscription_id: activeSubscriptions[0]?.id },
					);
				}

				const { result, event } = await atomicStateChange<{
					id: string;
					object: "payment_method";
					deleted: true;
				}>(ctx.context.adapter, ctx.context.internalAdapter, {
					execute: () => ctx.context.internalAdapter.deletePaymentMethod(id),
					event: () => ({
						type: EventsEnum.PAYMENT_METHOD_DELETED,
						data: {
							payment_method: { id, object: "payment_method", deleted: true },
						},
						object_type: "payment_method",
						object_id: id,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.PAYMENT_METHOD_DELETED,
							id,
						),
					}),
					afterEvent: async ({ event }) => {
						await ctx.context.internalAdapter.createAuditLog({
							action: AuditAction.DELETE,
							actor_type: AuditActor.API,
							object_type: "payment_method",
							object_id: id,
							changes: { before: existing },
							api_version: event.api_version,
							ip_address:
								ctx.request?.headers.get("x-forwarded-for") ??
								ctx.request?.headers.get("x-real-ip") ??
								undefined,
							user_agent: ctx.request?.headers.get("user-agent") ?? undefined,
							metadata: { request_id: ctx.context.requestId },
						});
					},
				});

				await runPostCommitEffects(ctx, {
					event,
					scope: "payment_method.delete",
					task: async () => {
						emitEvent(ctx.context, {
							type: "payment_method.deleted",
							data: buildEventData({
								domain: "payment_method",
								action: "deleted",
								resource: result,
								request: getPaymentMethodRequestMeta(
									ctx,
									route,
									startedAt,
									200,
								),
								apiEvent: getPaymentMethodApiEventMeta(event),
								details: {
									previous: existing,
								},
							}),
						});
					},
				});

				return ctx.json(result, { status: 200 });
			} catch (error) {
				emitPaymentMethodFailure(ctx, {
					type: "payment_method.delete_failed",
					route,
					startedAt,
					error,
					paymentMethodId: ctx.params.id,
				});
				throw error;
			}
		},
	);

export const listPaymentMethods = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payment_methods",
		{
			method: "GET",
			operationId: "listPaymentMethods",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: paymentMethodListRequestSchema,
			metadata: {
				$Infer: {
					query: {} as PaymentMethodListRequest,
				},
				openapi: openapi({
					summary: "List payment methods",
					tags: ["Payment Methods"],
					description:
						"List payment methods, with optional filtering by customer and provider.",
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
							schema: publicIdOpenApi("pm"),
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: publicIdOpenApi("pm"),
							description: endingBeforeDescription,
						},
						{
							name: "customer_id",
							in: "query",
							required: false,
							schema: publicIdOpenApi("cus"),
						},
						{
							name: "provider",
							in: "query",
							required: false,
							schema: { type: "string", enum: paymentMethodProviderEnum },
						},
					],
					responses: {
						"200": {
							description: "A paginated list of payment methods",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: paymentMethodListResponseOpenApiSchema,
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
			const route = "/payment_methods";

			try {
				const { limit, starting_after, ending_before, customer_id, provider } =
					ctx.query;
				const resolvedProvider = toPaymentMethodProvider(provider);

				const filters: { customer_id?: string; provider?: Providers } = {};

				if (customer_id) {
					filters.customer_id = customer_id;
				}

				if (resolvedProvider) {
					filters.provider = resolvedProvider;
				}

				const paymentMethods =
					await ctx.context.internalAdapter.listPaymentMethods(
						limit,
						starting_after,
						ending_before,
						filters,
					);

				emitEvent(ctx.context, {
					type: "payment_method.listed",
					data: buildEventData({
						domain: "payment_method",
						action: "listed",
						request: getPaymentMethodRequestMeta(ctx, route, startedAt, 200),
						details: {
							filters: {
								customer_id,
								provider: resolvedProvider,
								limit,
								starting_after,
								ending_before,
							},
							summary: {
								count: paymentMethods.data.length,
								hasMore: paymentMethods.has_more,
							},
						},
					}),
				});

				return ctx.json(paymentMethods, { status: 200 });
			} catch (error) {
				emitPaymentMethodFailure(ctx, {
					type: "payment_method.list_failed",
					route,
					startedAt,
					error,
					input: {
						...ctx.query,
					},
				});
				throw error;
			}
		},
	);
