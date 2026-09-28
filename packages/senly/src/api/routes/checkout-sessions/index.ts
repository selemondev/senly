import { ApiError, IdempotencyKeyRequiredError } from "@senly/errors";
import type { CheckoutSessionStatus } from "@senly/shared";
import {
	AuditAction,
	AuditActor,
	CheckoutSessionMode,
	EventsEnum,
} from "@senly/shared";

import {
	commonHeaders,
	endingBeforeDescription,
	startingAfterDescription,
} from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getApiEventMeta } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { openapi } from "@/core/api/utils/openapi";
import {
	internalErrorResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
} from "@/core/api/utils/openapi-responses";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import {
	acquireIdempotencyRecord,
	completeIdempotencyRecord,
	hashIdempotencyRequest,
	throwForReplay,
} from "@/core/idempotency";
import type {
	CheckoutSessionCreateRequest,
	CheckoutSessionPublicResponse,
} from "@/core/schemas";
import {
	CheckoutSessionCreateRequestSchema,
	CheckoutSessionListRequestSchema,
	checkoutSessionLineItemListRequestSchema,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

const checkoutSessionExample = {
	id: "cs_01923f3a-7c2e-7000-8000-000000000060",
	object: "checkout_session",
	mode: "PAYMENT",
	customer_id: "cus_01923f3a-7c2e-7000-8000-000000000001",
	customer_email: "amina.wanjiru@example.co.ke",
	public_token: "cs_pub_9Vk2sQ7pXn4TzL8mCbR1dHwYqF3jN0aE",
	status: "OPEN",
	url: "https://pay.example.co.ke/checkout/cs_pub_9Vk2sQ7pXn4TzL8mCbR1dHwYqF3jN0aE",
	checkout_link: {
		token: "cs_pub_9Vk2sQ7pXn4TzL8mCbR1dHwYqF3jN0aE",
		path: "/checkout/cs_pub_9Vk2sQ7pXn4TzL8mCbR1dHwYqF3jN0aE",
		url: "https://pay.example.co.ke/checkout/cs_pub_9Vk2sQ7pXn4TzL8mCbR1dHwYqF3jN0aE",
	},
	success_url: "/checkout/success",
	cancel_url: "/checkout/cancel",
	payment_intent_id: null,
	subscription_id: null,
	line_items: [
		{
			id: 1,
			object: "checkout_session_line_item",
			session_id: "cs_01923f3a-7c2e-7000-8000-000000000060",
			price_id: "price_01923f3a-7c2e-7000-8000-000000000020",
			quantity: 1,
			created_at: 1756290000,
		},
	],
	expires_at: 1756376400,
	metadata: {},
	created_at: 1756290000,
	updated_at: null,
	completed_at: null,
};

const checkoutSessionPublicExample = {
	id: "cs_01923f3a-7c2e-7000-8000-000000000060",
	object: "checkout_session",
	mode: "PAYMENT",
	customer_id: "cus_01923f3a-7c2e-7000-8000-000000000001",
	public_token: "cs_pub_9Vk2sQ7pXn4TzL8mCbR1dHwYqF3jN0aE",
	status: "OPEN",
	url: "https://pay.example.co.ke/checkout/cs_pub_9Vk2sQ7pXn4TzL8mCbR1dHwYqF3jN0aE",
	checkout_link: {
		token: "cs_pub_9Vk2sQ7pXn4TzL8mCbR1dHwYqF3jN0aE",
		path: "/checkout/cs_pub_9Vk2sQ7pXn4TzL8mCbR1dHwYqF3jN0aE",
		url: "https://pay.example.co.ke/checkout/cs_pub_9Vk2sQ7pXn4TzL8mCbR1dHwYqF3jN0aE",
	},
	success_url: "/checkout/success",
	cancel_url: "/checkout/cancel",
	payment_intent_id: null,
	subscription_id: null,
	line_items: [
		{
			id: 1,
			object: "checkout_session_line_item",
			session_id: "cs_01923f3a-7c2e-7000-8000-000000000060",
			price_id: "price_01923f3a-7c2e-7000-8000-000000000020",
			quantity: 1,
			created_at: 1756290000,
		},
	],
	expires_at: 1756376400,
	metadata: {},
	created_at: 1756290000,
	updated_at: null,
	completed_at: null,
};

export const createCheckoutSession = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/checkout/sessions",
		{
			method: "POST",
			operationId: "createCheckoutSession",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: CheckoutSessionCreateRequestSchema,
			metadata: {
				$Infer: {
					body: {} as CheckoutSessionCreateRequest,
				},
				openapi: openapi({
					summary: "Create a checkout session",
					tags: ["Checkout Sessions"],
					description:
						"Create a new checkout session. A checkout session represents a single payment or subscription setup flow for a customer.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										mode: {
											type: "string",
											enum: ["PAYMENT", "SUBSCRIPTION"],
											description:
												"The mode of the checkout session. 'PAYMENT' for one-time purchases, 'SUBSCRIPTION' for recurring billing.",
										},
										customer_id: {
											type: "string",
											format: "uuid",
											description: "The ID of the customer for this session.",
										},
										success_url: {
											type: "string",
											description:
												"App-relative path to redirect to after successful payment.",
											example: "/billing/success",
										},
										cancel_url: {
											type: "string",
											description:
												"App-relative path to redirect to if the customer cancels.",
											example: "/billing/cancel",
										},
										line_items: {
											type: "array",
											minItems: 1,
											items: {
												type: "object",
												properties: {
													price_id: {
														type: "string",
														format: "uuid",
														description: "The ID of the price to charge.",
													},
													quantity: {
														type: "integer",
														minimum: 1,
														description: "The quantity of the line item.",
													},
												},
												required: ["price_id", "quantity"],
											},
											description: "The line items the customer is purchasing.",
										},
										payment_method_id: {
											type: "string",
											format: "uuid",
											description:
												"Optional default payment method for the session.",
										},
										metadata: {
											type: "object",
											additionalProperties: {
												oneOf: [{ type: "string" }, { type: "number" }],
											},
											description: "Arbitrary key-value pairs.",
										},
										checkout: {
											type: "object",
											description:
												"Optional checkout-link configuration for generating a merchant-owned checkout URL.",
											properties: {
												base_url: {
													type: "string",
													format: "uri",
													description:
														"The merchant base URL used to build the checkout link.",
												},
												path: {
													type: "string",
													description:
														"The merchant checkout route prefix. Defaults to '/checkout'.",
												},
											},
											required: ["base_url"],
										},
									},
									required: [
										"mode",
										"customer_id",
										"success_url",
										"cancel_url",
										"line_items",
									],
								},
								example: {
									mode: "PAYMENT",
									customer_id: "cus_01923f3a-7c2e-7000-8000-000000000001",
									success_url: "/checkout/success",
									cancel_url: "/checkout/cancel",
									line_items: [
										{
											price_id: "price_01923f3a-7c2e-7000-8000-000000000020",
											quantity: 1,
										},
									],
									checkout: {
										base_url: "https://pay.example.co.ke",
									},
								},
							},
						},
					},
					responses: {
						"201": {
							description: "Checkout session created successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										$ref: "#/components/schemas/CheckoutSession",
									},
									example: checkoutSessionExample,
								},
							},
						},
						"400": {
							description: "Invalid request body",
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
															"LINE_ITEMS_REQUIRED",
															"PRICE_TYPE_MISMATCH",
														],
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
						"404": {
							description: "Customer or price not found",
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
															"CUSTOMER_NOT_FOUND",
															"PRICE_NOT_FOUND",
															"PAYMENT_METHOD_NOT_FOUND",
														],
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
			const {
				mode,
				customer_id,
				success_url,
				cancel_url,
				line_items,
				payment_method_id,
				metadata,
				checkout,
			} = ctx.body;

			const customer =
				await ctx.context.internalAdapter.findCustomerById(customer_id);

			if (!customer) {
				throw new ApiError(
					`No customer found with id: '${customer_id}'`,
					"CUSTOMER_NOT_FOUND",
					404,
				);
			}

			if (!line_items || line_items.length === 0) {
				throw new ApiError(
					"At least one line item is required",
					"LINE_ITEMS_REQUIRED",
					400,
				);
			}

			const productIds = new Set<string>();
			for (const item of line_items) {
				const price = await ctx.context.internalAdapter.findPriceById(
					item.price_id,
				);

				if (!price) {
					throw new ApiError(
						`Price '${item.price_id}' not found`,
						"PRICE_NOT_FOUND",
						404,
					);
				}

				if (!price.active) {
					throw new ApiError(
						`Price '${item.price_id}' is not active`,
						"PRICE_NOT_ACTIVE",
						400,
					);
				}
				productIds.add(price.product_id);

				if (mode === CheckoutSessionMode.PAYMENT && price.type !== "ONE_TIME") {
					throw new ApiError(
						`Price '${item.price_id}' is recurring but session mode is 'PAYMENT'. Use mode 'SUBSCRIPTION' for recurring prices.`,
						"PRICE_TYPE_MISMATCH",
						400,
					);
				}

				if (
					mode === CheckoutSessionMode.SUBSCRIPTION &&
					!["RECURRING", "METERED"].includes(price.type)
				) {
					throw new ApiError(
						`Price '${item.price_id}' has no recurring billing cadence. Use mode 'PAYMENT' for one-time prices.`,
						"PRICE_TYPE_MISMATCH",
						400,
					);
				}
			}

			if (payment_method_id) {
				const paymentMethod =
					await ctx.context.internalAdapter.findPaymentMethodById(
						payment_method_id,
					);

				if (!paymentMethod) {
					throw new ApiError(
						`Payment method '${payment_method_id}' not found`,
						"PAYMENT_METHOD_NOT_FOUND",
						404,
					);
				}

				if (paymentMethod.customer_id !== customer_id) {
					throw new ApiError(
						`Payment method '${payment_method_id}' does not belong to customer '${customer_id}'`,
						"PAYMENT_METHOD_MISMATCH",
						400,
					);
				}
			}

			// toPaymentEndpoints always sets a `headers` key, so better-call's getHeader never
			// falls back to a passed Request's headers on its own.
			const idempotencyKey =
				(
					ctx.getHeader("idempotency-key") ??
					ctx.request?.headers.get("idempotency-key")
				)?.trim() ?? "";
			const idempotencyScope = `checkout_session.create:${customer_id}`;
			if (!idempotencyKey) {
				throw new IdempotencyKeyRequiredError(idempotencyScope);
			}

			const requestHash = hashIdempotencyRequest({
				mode,
				customer_id,
				success_url,
				cancel_url,
				line_items,
				payment_method_id: payment_method_id ?? null,
				metadata: metadata ?? null,
				checkout: checkout ?? null,
			});

			const idempotency = await acquireIdempotencyRecord(ctx.context, {
				scope: idempotencyScope,
				key: idempotencyKey,
				requestHash,
			});

			if (idempotency.kind === "completed") {
				return ctx.json(idempotency.response as Record<string, unknown>, {
					status: idempotency.record.response_status ?? 201,
				});
			}
			throwForReplay(idempotency);

			const { result: session, event } = await atomicStateChange(
				ctx.context.adapter,
				ctx.context.internalAdapter,
				{
					execute: async () => {
						const purchaseBenefits =
							mode === CheckoutSessionMode.PAYMENT
								? await ctx.context.internalAdapter.findBenefitsForProducts([
										...productIds,
									])
								: [];
						return ctx.context.internalAdapter.createCheckoutSession({
							mode,
							customer_id,
							customer_email: customer.email,
							success_url,
							cancel_url,
							line_items,
							payment_method_id,
							metadata: {
								...metadata,
								_senly_benefit_ids: purchaseBenefits.map(
									(benefit) => benefit.id,
								),
							},
							checkout,
						});
					},

					event: (session) => ({
						type: EventsEnum.CHECKOUT_SESSION_CREATED,
						data: { checkout_session: session },
						object_type: "checkout_session",
						object_id: session.id,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.CHECKOUT_SESSION_CREATED,
							session.id,
						),
					}),

					afterEvent: async ({ result: session, event }) => {
						await ctx.context.internalAdapter.createAuditLog({
							action: AuditAction.CREATE,
							actor_type: AuditActor.API,
							object_type: "checkout_session",
							object_id: session.id,
							changes: { after: session },
							api_version: event.api_version,
							metadata: {
								request_id: ctx.context.requestId,
							},
						});
						// Runs inside the same transaction (AsyncLocalStorage-scoped),
						// so the session and its idempotency completion commit
						// atomically — a crash can't leave a committed session behind a
						// pending record that a retry would re-execute.
						await completeIdempotencyRecord(ctx.context, {
							recordId: idempotency.record.id,
							lockToken: idempotency.record.locked_until!,
							responseBody: session,
							responseStatus: 201,
						});
					},
				},
			);

			await runPostCommitEffects(ctx, {
				event,
				scope: "checkout.session.create",
				task: async () => {
					emitEvent(ctx.context, {
						type: "checkout_session.created",
						data: buildEventData({
							domain: "checkout_session",
							action: "created",
							resource: session,
							apiEvent: getApiEventMeta(event),
						}),
					});
				},
			});

			return ctx.json(session, { status: 201 });
		},
	);
export const retrieveCheckoutSession = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/checkout/sessions/:id",
		{
			method: "GET",
			operationId: "retrieveCheckoutSession",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			metadata: {
				$Infer: {
					body: {},
				},
				openapi: openapi({
					summary: "Retrieve a checkout session",
					tags: ["Checkout Sessions"],
					description: "Retrieve a checkout session by its ID.",
					parameters: [
						{
							name: "id",
							in: "path",
							required: true,
							schema: {
								type: "string",
								format: "uuid",
							},
						},
					],
					responses: {
						"200": {
							description: "Checkout session retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										$ref: "#/components/schemas/CheckoutSession",
									},
									example: checkoutSessionExample,
								},
							},
						},
						"404": {
							description: "Checkout session not found",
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
														enum: ["CHECKOUT_SESSION_NOT_FOUND"],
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
			const { id } = ctx.params;

			const session =
				await ctx.context.internalAdapter.findCheckoutSessionById(id);

			if (!session) {
				throw new ApiError(
					`No checkout session found with id: '${id}'`,
					"CHECKOUT_SESSION_NOT_FOUND",
					404,
				);
			}

			const lineItems =
				await ctx.context.internalAdapter.findCheckoutSessionLineItemsBySession(
					id,
				);

			return ctx.json(
				{ ...session, line_items: lineItems.data },
				{
					status: 200,
				},
			);
		},
	);
export const retrieveCheckoutSessionByPublicToken = (
	rateLimiter: RateLimiters,
) =>
	createPaymentEndpoint(
		"/checkout/sessions/public/:token",
		{
			method: "GET",
			operationId: "retrieveCheckoutSessionByPublicToken",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			metadata: {
				$Infer: {
					body: {},
				},
				openapi: openapi({
					summary: "Retrieve a session by token",
					tags: ["Checkout Sessions"],
					description:
						"Retrieve a checkout session by its public token for checkout page loading.",
					parameters: [
						{
							name: "token",
							in: "path",
							required: true,
							schema: {
								type: "string",
							},
						},
					],
					responses: {
						"200": {
							description: "Checkout session retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										$ref: "#/components/schemas/CheckoutSessionPublicResponse",
									},
									example: checkoutSessionPublicExample,
								},
							},
						},
						"404": {
							description: "Checkout session not found",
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
														enum: ["CHECKOUT_SESSION_NOT_FOUND"],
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
			const { token } = ctx.params;

			const session =
				await ctx.context.internalAdapter.findCheckoutSessionByPublicToken(
					token,
				);

			if (!session) {
				throw new ApiError(
					`No checkout session found with token: '${token}'`,
					"CHECKOUT_SESSION_NOT_FOUND",
					404,
				);
			}

			return ctx.json(
				{
					id: session.id,
					object: session.object,
					mode: session.mode,
					customer_id: session.customer_id,
					public_token: session.public_token,
					status: session.status,
					url: session.url,
					checkout_link: session.checkout_link,
					success_url: session.success_url,
					cancel_url: session.cancel_url,
					payment_intent_id: session.payment_intent_id,
					subscription_id: session.subscription_id,
					line_items: session.line_items,
					expires_at: session.expires_at,
					metadata: session.metadata,
					created_at: session.created_at,
					updated_at: session.updated_at,
					completed_at: session.completed_at,
				} satisfies CheckoutSessionPublicResponse,
				{ status: 200 },
			);
		},
	);
export const listCheckoutSessions = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/checkout/sessions",
		{
			method: "GET",
			operationId: "listCheckoutSessions",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: CheckoutSessionListRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "List checkout sessions",
					tags: ["Checkout Sessions"],
					description:
						"List all checkout sessions, with optional filtering and cursor-based pagination.",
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
							schema: {
								type: "string",
								format: "uuid",
							},
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: {
								type: "string",
								format: "uuid",
							},
							description: endingBeforeDescription,
						},
						{
							name: "customer_id",
							in: "query",
							required: false,
							schema: {
								type: "string",
								format: "uuid",
								description: "Filter by customer ID.",
							},
						},
						{
							name: "status",
							in: "query",
							required: false,
							schema: {
								type: "string",
								enum: ["open", "complete", "expired"],
								description: "Filter by session status.",
							},
						},
					],
					responses: {
						"200": {
							description: "A paginated list of checkout sessions",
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
													$ref: "#/components/schemas/CheckoutSession",
												},
											},
											has_more: { type: "boolean" },
											url: { type: "string" },
										},
										required: ["object", "data", "has_more", "url"],
									},
									example: {
										object: "list",
										data: [checkoutSessionExample],
										has_more: false,
										url: "/v1/checkout_sessions",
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
			const { limit, starting_after, ending_before, customer_id, status } =
				ctx.query;

			if (starting_after && ending_before) {
				throw new ApiError(
					"starting_after and ending_before are mutually exclusive. Use one or the other.",
					"MUTUALLY_EXCLUSIVE_PARAMS",
					400,
				);
			}

			const sessions = await ctx.context.internalAdapter.listCheckoutSessions(
				limit,
				starting_after,
				ending_before,
				{
					customer_id: customer_id,
					status: status as CheckoutSessionStatus,
				},
			);

			return ctx.json(sessions, { status: 200 });
		},
	);

export const expireCheckoutSession = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/checkout/sessions/:id/expire",
		{
			method: "POST",
			operationId: "expireCheckoutSession",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			metadata: {
				$Infer: {
					body: {},
				},
				openapi: openapi({
					summary: "Expire a checkout session",
					tags: ["Checkout Sessions"],
					description:
						"Manually expire an open checkout session. A session can only be expired if its status is 'open'.",
					parameters: [
						{
							name: "id",
							in: "path",
							required: true,
							schema: {
								type: "string",
								format: "uuid",
							},
						},
					],
					responses: {
						"200": {
							description: "Checkout session expired successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										$ref: "#/components/schemas/CheckoutSession",
									},
									example: {
										...checkoutSessionExample,
										status: "EXPIRED",
										updated_at: 1756293600,
									},
								},
							},
						},
						"400": {
							description: "Session cannot be expired (not in 'open' status)",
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
														enum: ["SESSION_NOT_OPEN"],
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
						"404": {
							description: "Checkout session not found",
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
														enum: ["CHECKOUT_SESSION_NOT_FOUND"],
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
			const { id } = ctx.params;

			const existing =
				await ctx.context.internalAdapter.findCheckoutSessionById(id);

			if (!existing) {
				throw new ApiError(
					`No checkout session found with id: '${id}'`,
					"CHECKOUT_SESSION_NOT_FOUND",
					404,
				);
			}

			if (existing.status !== "OPEN") {
				throw new ApiError(
					`Checkout session '${id}' is already '${existing.status}' and cannot be expired`,
					"SESSION_NOT_OPEN",
					400,
				);
			}

			const { result: session, event } = await atomicStateChange(
				ctx.context.adapter,
				ctx.context.internalAdapter,
				{
					execute: async () => {
						const expired =
							await ctx.context.internalAdapter.expireCheckoutSession(id);

						if (!expired) {
							const current =
								await ctx.context.internalAdapter.findCheckoutSessionById(id);
							throw new ApiError(
								`Checkout session '${id}' is already '${current?.status ?? "unknown"}' and cannot be expired`,
								"SESSION_NOT_OPEN",
								400,
							);
						}

						return expired;
					},

					event: (session) => ({
						type: EventsEnum.CHECKOUT_SESSION_EXPIRED,
						data: { checkout_session: session },
						object_type: "checkout_session",
						object_id: id,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.CHECKOUT_SESSION_EXPIRED,
							id,
						),
					}),

					afterEvent: async ({ result: session, event }) => {
						await ctx.context.internalAdapter.createAuditLog({
							action: AuditAction.UPDATE,
							actor_type: AuditActor.API,
							object_type: "checkout_session",
							object_id: id,
							changes: {
								before: { status: existing.status },
								after: { status: session.status },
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
				ctx as {
					context: PaymentContext & { requestId?: string };
					request?: Request;
				},
				{
					event,
					scope: "checkout.session.expire",
					task: async () => {
						emitEvent(ctx.context, {
							type: "checkout_session.expired",
							data: buildEventData({
								domain: "checkout_session",
								action: "expired",
								resource: session,
								apiEvent: getApiEventMeta(event),
							}),
						});
					},
				},
			);

			return ctx.json(session, { status: 200 });
		},
	);
export const listCheckoutSessionLineItems = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/checkout/sessions/:id/line_items",
		{
			method: "GET",
			operationId: "listCheckoutSessionLineItems",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: checkoutSessionLineItemListRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "List checkout session line items",
					tags: ["Checkout Sessions"],
					description:
						"List all line items associated with a checkout session.",
					parameters: [
						{
							name: "id",
							in: "path",
							required: true,
							schema: {
								type: "string",
								format: "uuid",
								description: "The checkout session ID.",
							},
						},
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
						},
						{
							name: "starting_after",
							in: "query",
							required: false,
							schema: {
								type: "integer",
								minimum: 1,
							},
							description: startingAfterDescription,
						},
						{
							name: "ending_before",
							in: "query",
							required: false,
							schema: {
								type: "integer",
								minimum: 1,
							},
							description: endingBeforeDescription,
						},
					],
					responses: {
						"200": {
							description: "A paginated list of line items",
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
													type: "object",
													properties: {
														id: { type: "integer" },
														object: {
															type: "string",
															enum: ["checkout_session_line_item"],
														},
														session_id: { type: "string" },
														price_id: { type: "string" },
														quantity: { type: "integer" },
														created_at: { type: "integer" },
													},
													required: [
														"id",
														"object",
														"session_id",
														"price_id",
														"quantity",
														"created_at",
													],
												},
											},
											session_id: { type: "string" },
											has_more: { type: "boolean" },
											url: { type: "string" },
										},
										required: [
											"object",
											"data",
											"session_id",
											"has_more",
											"url",
										],
									},
									example: {
										object: "list",
										data: [
											{
												id: 1,
												object: "checkout_session_line_item",
												session_id: "cs_01923f3a-7c2e-7000-8000-000000000060",
												price_id: "price_01923f3a-7c2e-7000-8000-000000000020",
												quantity: 1,
												created_at: 1756290000,
											},
										],
										session_id: "cs_01923f3a-7c2e-7000-8000-000000000060",
										has_more: false,
										url: "/v1/checkout_sessions_line_items",
									},
								},
							},
						},
						"404": {
							description: "Checkout session not found",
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
														enum: ["CHECKOUT_SESSION_NOT_FOUND"],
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
			const { id } = ctx.params;
			const { limit, starting_after, ending_before } = ctx.query;

			if (starting_after && ending_before) {
				throw new ApiError(
					"starting_after and ending_before are mutually exclusive. Use one or the other.",
					"MUTUALLY_EXCLUSIVE_PARAMS",
					400,
				);
			}

			const session =
				await ctx.context.internalAdapter.findCheckoutSessionById(id);

			if (!session) {
				throw new ApiError(
					`No checkout session found with id: '${id}'`,
					"CHECKOUT_SESSION_NOT_FOUND",
					404,
				);
			}

			const lineItems =
				await ctx.context.internalAdapter.findCheckoutSessionLineItemsBySession(
					id,
					limit,
					starting_after,
					ending_before,
				);

			return ctx.json(lineItems, { status: 200 });
		},
	);
