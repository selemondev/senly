import { isDeepStrictEqual } from "node:util";

import { ApiError, IdempotencyKeyRequiredError } from "@senly/errors";
import {
	AuditAction,
	AuditActor,
	CheckoutSessionMode,
	type Currency,
	EventsEnum,
	Price,
} from "@senly/shared";

import { commonHeaders, startingAfterDescription } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getApiEventMeta } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import {
	type BetterCallOpenAPISchema,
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
import { replayedBody } from "@/core/api/utils/route-idempotency";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { realClock } from "@/core/context/clock";
import {
	claimIdempotencyRecord,
	completeIdempotencyRecord,
	findIdempotencyReplay,
	idempotencyRequestHashes,
	readIdempotencyKey,
	settleIdempotencyFailure,
} from "@/core/idempotency";
import {
	openPaymentLinkCheckoutSession,
	paymentLinkLineItems,
	paymentLinkResponse,
	paymentLinkStore,
} from "@/core/payment-links/store";
import {
	priceAvailability,
	refuseUnsellablePrice,
} from "@/core/prices/availability";
import { findPriceAmountIn } from "@/core/prices/currency-options";
import type {
	PaymentLinkPublicResponse,
	PaymentLinkVisitResponse,
} from "@/core/schemas";
import {
	paymentLinkCreateRequestSchema,
	paymentLinkIdRequestSchema,
	paymentLinkListRequestSchema,
	paymentLinkTokenRequestSchema,
	paymentLinkUpdateRequestSchema,
	paymentLinkVisitRequestSchema,
	PUBLISHED_CURRENCIES,
	PUBLISHED_CURRENCY,
} from "@/core/schemas";
import type { RateLimiters } from "@/core/types/redis";
import {
	buildCheckoutSessionPath,
	buildCheckoutSessionUrl,
	generatePublicToken,
	normalizeCheckoutBasePath,
	normalizeCheckoutBaseUrl,
} from "@/core/utils/checkout-links";

import { createPaymentEndpoint } from "../..";

const DEFAULT_LINK_PATH = "/buy";
const PAYMENT_LINK_TOKEN_PREFIX = "plink_pub";

const paymentLinkExample = {
	id: "plink_01923f3a-7c2e-7000-8000-000000000080",
	object: "payment_link",
	mode: "PAYMENT",
	currency: PUBLISHED_CURRENCY,
	active: true,
	token: "plink_pub_Qx7mN2pV9kLr4TzB8cWd1HsYf3jA0eGu",
	url: "https://shop.example.co.ke/buy/plink_pub_Qx7mN2pV9kLr4TzB8cWd1HsYf3jA0eGu",
	line_items: [
		{ price_id: "price_01923f3a-7c2e-7000-8000-000000000020", quantity: 1 },
	],
	success_url: "/checkout/success",
	cancel_url: "/checkout/cancel",
	allow_promotion_codes: false,
	trial_period_days: null,
	purchase_limit: null,
	ends_at: null,
	test_clock_id: null,
	metadata: {},
	created_at: 1756290000,
	updated_at: 1756290000,
};

const paymentLinkPublicExample = {
	object: "payment_link",
	token: "plink_pub_Qx7mN2pV9kLr4TzB8cWd1HsYf3jA0eGu",
	mode: "PAYMENT",
	active: true,
	allow_promotion_codes: false,
	trial_period_days: null,
	line_items: [
		{
			price_id: "price_01923f3a-7c2e-7000-8000-000000000020",
			quantity: 2,
			description: "Team plan",
			type: "ONE_TIME",
			billing_interval: null,
			billing_interval_count: null,
			unit_amount: 150000,
			amount: 300000,
		},
	],
	currency: PUBLISHED_CURRENCY,
	amount_total: 300000,
};

const paymentLinkVisitExample = {
	object: "checkout_session",
	id: "cs_01923f3a-7c2e-7000-8000-000000000090",
	public_token: "cs_pub_Lp3vR8nQ2xWm7KdT5yBc9HsJf1gA4eZu",
	url: "https://shop.example.co.ke/checkout/cs_pub_Lp3vR8nQ2xWm7KdT5yBc9HsJf1gA4eZu",
	payment_link_id: "plink_01923f3a-7c2e-7000-8000-000000000080",
};

const paymentLinkSchemaOpenApi: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		id: publicIdOpenApi("plink"),
		object: { type: "string", enum: ["payment_link"] },
		mode: { type: "string", enum: ["PAYMENT", "SUBSCRIPTION"] },
		currency: { type: "string", enum: [...PUBLISHED_CURRENCIES] },
		active: { type: "boolean" },
		token: {
			type: "string",
			description: "Public token in the link's url.",
		},
		url: {
			type: "string",
			format: "uri",
			description: "Page on the merchant site that sells this link.",
		},
		line_items: {
			type: "array",
			items: {
				type: "object",
				properties: {
					price_id: publicIdOpenApi("price"),
					quantity: { type: "integer", minimum: 1 },
				},
				required: ["price_id", "quantity"],
			},
		},
		success_url: { type: "string", example: "/checkout/success" },
		cancel_url: { type: "string", example: "/checkout/cancel" },
		allow_promotion_codes: { type: "boolean" },
		trial_period_days: { type: "integer", nullable: true },
		purchase_limit: { type: "integer", nullable: true },
		ends_at: { type: "integer", nullable: true },
		test_clock_id: publicIdOpenApi("clock", { nullable: true }),
		metadata: { type: "object" },
		created_at: { type: "integer" },
		updated_at: { type: "integer" },
	},
	required: [
		"id",
		"object",
		"mode",
		"currency",
		"active",
		"token",
		"url",
		"line_items",
		"success_url",
		"cancel_url",
		"allow_promotion_codes",
		"trial_period_days",
		"purchase_limit",
		"ends_at",
		"test_clock_id",
		"metadata",
		"created_at",
		"updated_at",
	],
};

const tokenParameter = {
	name: "token",
	in: "path",
	required: true,
	schema: { type: "string" },
	description: "Public token of the payment link.",
};

const errorResponse = (description: string, codes: string[]) => ({
	description,
	headers: { ...commonHeaders },
	content: {
		"application/json": {
			schema: errorSchema("invalid_request_error", codes),
		},
	},
});

const paymentLinkResponseContent = (description: string) => ({
	description,
	headers: { ...commonHeaders },
	content: {
		"application/json": {
			schema: paymentLinkSchemaOpenApi,
			example: paymentLinkExample,
		},
	},
});

const idempotencyConflictResponse = errorResponse(
	"A request with this Idempotency-Key is in progress, expired or lost its lock",
	[
		"IDEMPOTENCY_IN_PROGRESS",
		"IDEMPOTENCY_OWNERSHIP_LOST",
		"IDEMPOTENCY_RECORD_EXPIRED",
	],
);

const idempotencyReuseResponse = errorResponse(
	"Idempotency key reused with a different request",
	["IDEMPOTENCY_KEY_REUSE"],
);

const linkNotFound = (idOrToken: string) =>
	new ApiError(
		`No payment link found with id or token: '${idOrToken}'`,
		"PAYMENT_LINK_NOT_FOUND",
		404,
	);

type PaymentLinkCreated = Awaited<
	ReturnType<ReturnType<typeof paymentLinkStore>["create"]>
>;

export const createPaymentLink = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payment_links",
		{
			method: "POST",
			operationId: "createPaymentLink",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: paymentLinkCreateRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Create a payment link",
					tags: ["Payment Links"],
					description:
						"Create a reusable payment link for a fixed set of prices and quantities. One-time prices make a PAYMENT link; recurring and metered prices with one billing interval make a SUBSCRIPTION link. The link's url is checkout.base_url, then checkout.link_path (default '/buy'), then the link token. Each visitor to that page opens a new checkout session with POST /payment_links/public/{token}/sessions.",
					parameters: [idempotencyKeyParameter(true)],
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										line_items: {
											type: "array",
											minItems: 1,
											items: {
												type: "object",
												properties: {
													price_id: publicIdOpenApi("price", {
														description: "Active price the link sells.",
													}),
													quantity: { type: "integer", minimum: 1 },
												},
												required: ["price_id", "quantity"],
											},
										},
										currency: {
											type: "string",
											enum: [...PUBLISHED_CURRENCIES],
											description:
												"Optional currency for the link. Defaults to the first price's currency.",
										},
										success_url: {
											type: "string",
											description:
												"App-relative path each opened session redirects to after payment.",
											example: "/checkout/success",
										},
										cancel_url: {
											type: "string",
											description:
												"App-relative path each opened session redirects to on cancel.",
											example: "/checkout/cancel",
										},
										checkout: {
											type: "object",
											properties: {
												base_url: { type: "string", format: "uri" },
												path: {
													type: "string",
													description:
														"Route of the checkout page each opened session uses. Defaults to '/checkout'.",
												},
												link_path: {
													type: "string",
													description:
														"Route of the page that sells the link. Defaults to '/buy'.",
												},
											},
											required: ["base_url"],
										},
										allow_promotion_codes: {
											type: "boolean",
											description:
												"Lets visitors enter a discount code on each opened session. Defaults to false.",
										},
										trial_period_days: {
											type: "integer",
											minimum: 1,
											maximum: 730,
											description:
												"Free trial days on subscriptions the link starts. SUBSCRIPTION links only.",
										},
										purchase_limit: {
											type: "integer",
											minimum: 1,
											maximum: 1000000,
											description:
												"Places the link sells. A session that is complete, or open and unexpired, holds one place. A link with every place held refuses new sessions with 409 PAYMENT_LINK_SOLD_OUT.",
										},
										ends_at: {
											type: "integer",
											description:
												"Unix seconds after which the link refuses new sessions with 409 PAYMENT_LINK_ENDED. Must be in the future.",
										},
										test_clock_id: publicIdOpenApi("clock"),
										metadata: {
											type: "object",
											additionalProperties: {
												oneOf: [{ type: "string" }, { type: "number" }],
											},
										},
									},
									required: [
										"line_items",
										"success_url",
										"cancel_url",
										"checkout",
									],
								},
								example: {
									line_items: [
										{
											price_id: "price_01923f3a-7c2e-7000-8000-000000000020",
											quantity: 1,
										},
									],
									success_url: "/checkout/success",
									cancel_url: "/checkout/cancel",
									checkout: { base_url: "https://shop.example.co.ke" },
								},
							},
						},
					},
					responses: {
						"201": paymentLinkResponseContent("Payment link created"),
						"400": {
							description:
								"Invalid request body or Idempotency-Key, or prices that cannot share one link",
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
											"PRICE_NOT_ACTIVE",
											"PRODUCT_NOT_ACTIVE",
											"CURRENCY_MISMATCH",
											"PAYMENT_LINK_PRICE_MIX",
											"PRICE_BILLING_INTERVAL_MISMATCH",
											"PAYMENT_LINK_TRIAL_NOT_ALLOWED",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": errorResponse("Price not found", ["PRICE_NOT_FOUND"]),
						"409": idempotencyConflictResponse,
						"415": unsupportedMediaTypeResponse,
						"422": idempotencyReuseResponse,
						"429": rateLimitResponse,
						"500": transactionalInternalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const body = ctx.body;
			const { internalAdapter } = ctx.context;

			const idempotencyKey = readIdempotencyKey(ctx) ?? "";
			const idempotencyScope = "payment_link.create";
			if (!idempotencyKey) {
				throw new IdempotencyKeyRequiredError(idempotencyScope);
			}
			const requestHashes = idempotencyRequestHashes({
				line_items: body.line_items,
				currency: body.currency ?? null,
				success_url: body.success_url,
				cancel_url: body.cancel_url,
				checkout: body.checkout,
				allow_promotion_codes: body.allow_promotion_codes ?? false,
				trial_period_days: body.trial_period_days ?? null,
				purchase_limit: body.purchase_limit ?? null,
				ends_at: body.ends_at ?? null,
				test_clock_id: body.test_clock_id ?? null,
				metadata: body.metadata ?? null,
			});
			const replay = await findIdempotencyReplay(ctx.context, {
				scope: idempotencyScope,
				key: idempotencyKey,
				...requestHashes,
			});
			if (replay) {
				return ctx.json(replayedBody<PaymentLinkCreated>(replay.response), {
					status: replay.responseStatus ?? 201,
				});
			}

			let linkCurrency: Currency | null = body.currency ?? null;
			const types = new Set<"ONE_TIME" | "RECURRING">();
			const cadences = new Set<string>();
			for (const item of body.line_items) {
				const price = await internalAdapter.findPriceById(item.price_id, {
					includeArchived: true,
				});
				if (!price) {
					throw new ApiError(
						`Price '${item.price_id}' not found`,
						"PRICE_NOT_FOUND",
						404,
					);
				}
				if (priceAvailability(price) !== "available") {
					throw new ApiError(
						`Price '${item.price_id}' is not active`,
						"PRICE_NOT_ACTIVE",
						400,
					);
				}
				await refuseUnsellablePrice(internalAdapter, item.price_id, price);
				const targetCurrency = linkCurrency ?? price.currency;
				linkCurrency = targetCurrency;
				const resolved = await findPriceAmountIn(
					ctx.context.adapter,
					price.id,
					targetCurrency,
				);
				if (!resolved) {
					throw new ApiError(
						`Price '${item.price_id}' has no amount configured for currency ${targetCurrency}`,
						"CURRENCY_MISMATCH",
						400,
						{ param: "line_items", currency: targetCurrency },
					);
				}
				if (price.type === Price.ONE_TIME) {
					types.add("ONE_TIME");
				} else {
					types.add("RECURRING");
					cadences.add(
						`${price.billing_interval}:${price.billing_interval_count ?? 1}`,
					);
				}
			}
			if (!linkCurrency) {
				throw new ApiError(
					"At least one line item is required",
					"VALIDATION_ERROR",
					400,
					{ param: "line_items" },
				);
			}
			if (types.size > 1) {
				throw new ApiError(
					"A payment link sells either one-time prices or recurring and metered prices, not both.",
					"PAYMENT_LINK_PRICE_MIX",
					400,
				);
			}
			if (cadences.size > 1) {
				throw new ApiError(
					"All prices of a SUBSCRIPTION payment link must share one billing interval.",
					"PRICE_BILLING_INTERVAL_MISMATCH",
					400,
				);
			}
			const mode = types.has("ONE_TIME")
				? CheckoutSessionMode.PAYMENT
				: CheckoutSessionMode.SUBSCRIPTION;
			if (
				body.trial_period_days !== undefined &&
				mode !== CheckoutSessionMode.SUBSCRIPTION
			) {
				throw new ApiError(
					"trial_period_days applies only to payment links with recurring or metered prices.",
					"PAYMENT_LINK_TRIAL_NOT_ALLOWED",
					400,
				);
			}

			if (
				body.ends_at !== undefined &&
				body.ends_at * 1000 <= realClock.now().getTime()
			) {
				throw new ApiError(
					"ends_at must be a time in the future.",
					"VALIDATION_ERROR",
					400,
					{ param: "ends_at" },
				);
			}

			const token = generatePublicToken(PAYMENT_LINK_TOKEN_PREFIX);
			const url = buildCheckoutSessionUrl(
				normalizeCheckoutBaseUrl(body.checkout.base_url),
				buildCheckoutSessionPath(
					normalizeCheckoutBasePath(
						body.checkout.link_path ?? DEFAULT_LINK_PATH,
					),
					token,
				),
			);

			const idempotency = await claimIdempotencyRecord(ctx.context, {
				scope: idempotencyScope,
				key: idempotencyKey,
				...requestHashes,
			});
			if (idempotency.kind === "replay") {
				return ctx.json(
					replayedBody<PaymentLinkCreated>(idempotency.response),
					{
						status: idempotency.responseStatus ?? 201,
					},
				);
			}

			const store = paymentLinkStore(ctx.context.adapter);
			const { result: link, event } = await atomicStateChange(
				ctx.context.adapter,
				internalAdapter,
				{
					requireTransaction: true,
					execute: () =>
						store.create({
							public_token: token,
							mode,
							line_items: body.line_items,
							currency: linkCurrency,
							success_url: body.success_url,
							cancel_url: body.cancel_url,
							checkout_base_url: body.checkout.base_url,
							checkout_path: body.checkout.path ?? null,
							url,
							allow_promotion_codes: body.allow_promotion_codes ?? false,
							trial_period_days: body.trial_period_days ?? null,
							purchase_limit: body.purchase_limit ?? null,
							ends_at:
								body.ends_at === undefined
									? null
									: new Date(body.ends_at * 1000),
							test_clock_id: body.test_clock_id ?? null,
							metadata: body.metadata ?? {},
						}),
					event: (created) => ({
						type: EventsEnum.PAYMENT_LINK_CREATED,
						data: { payment_link: created },
						object_type: "payment_link",
						object_id: created.id,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.PAYMENT_LINK_CREATED,
							created.id,
						),
					}),
					afterEvent: async ({ result: created, event }) => {
						await internalAdapter.createAuditLog({
							action: AuditAction.CREATE,
							actor_type: AuditActor.API,
							object_type: "payment_link",
							object_id: created.id,
							changes: { after: created },
							api_version: event.api_version,
							metadata: { request_id: ctx.context.requestId },
						});
						await completeIdempotencyRecord(ctx.context, {
							recordId: idempotency.recordId,
							lockToken: idempotency.lockToken,
							responseBody: created,
							responseStatus: 201,
						});
					},
				},
			).catch(async (error: unknown) => {
				throw await settleIdempotencyFailure(ctx.context, {
					recordId: idempotency.recordId,
					lockToken: idempotency.lockToken,
					error,
					requestId: ctx.context.requestId,
				});
			});

			await runPostCommitEffects(ctx, {
				event,
				scope: "payment_link.create",
				task: async () => {
					emitEvent(ctx.context, {
						type: "payment_link.created",
						data: buildEventData({
							domain: "payment_link",
							action: "created",
							resource: link,
							apiEvent: getApiEventMeta(event),
						}),
					});
				},
			});

			return ctx.json(link, { status: 201 });
		},
	);

export const retrievePaymentLink = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payment_links/:id",
		{
			method: "GET",
			operationId: "retrievePaymentLink",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: paymentLinkIdRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Retrieve a payment link",
					tags: ["Payment Links"],
					description: "Retrieve a payment link by its ID.",
					responses: {
						"200": paymentLinkResponseContent("Payment link"),
						"400": {
							description: "Invalid payment link ID",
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
						"404": errorResponse("Payment link not found", [
							"PAYMENT_LINK_NOT_FOUND",
						]),
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const row = await paymentLinkStore(ctx.context.adapter).findById(
				ctx.params.id,
			);
			if (!row) throw linkNotFound(ctx.params.id);
			return ctx.json(paymentLinkResponse(row), { status: 200 });
		},
	);

export const updatePaymentLink = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payment_links/:id",
		{
			method: "POST",
			operationId: "updatePaymentLink",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: paymentLinkIdRequestSchema,
			body: paymentLinkUpdateRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Update a payment link",
					tags: ["Payment Links"],
					description:
						"Turn a payment link on or off, allow or refuse discount codes, or replace its metadata. An inactive link opens no new checkout sessions; sessions it already opened stay payable until they expire.",
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										active: { type: "boolean" },
										allow_promotion_codes: { type: "boolean" },
										metadata: {
											type: "object",
											additionalProperties: {
												oneOf: [{ type: "string" }, { type: "number" }],
											},
										},
									},
								},
								example: { active: false },
							},
						},
					},
					responses: {
						"200": paymentLinkResponseContent("Payment link updated"),
						"400": {
							description: "Invalid request body or payment link ID",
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
						"404": errorResponse("Payment link not found", [
							"PAYMENT_LINK_NOT_FOUND",
						]),
						"415": unsupportedMediaTypeResponse,
						"429": rateLimitResponse,
						"500": transactionalInternalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { internalAdapter } = ctx.context;
			const store = paymentLinkStore(ctx.context.adapter);
			const beforeRow = await store.findById(ctx.params.id);
			if (!beforeRow) throw linkNotFound(ctx.params.id);
			const before = paymentLinkResponse(beforeRow);
			const previousAttributes = {
				...(ctx.body.active !== undefined &&
					ctx.body.active !== before.active && { active: before.active }),
				...(ctx.body.allow_promotion_codes !== undefined &&
					ctx.body.allow_promotion_codes !== before.allow_promotion_codes && {
						allow_promotion_codes: before.allow_promotion_codes,
					}),
				...(ctx.body.metadata !== undefined &&
					!isDeepStrictEqual(ctx.body.metadata, before.metadata) && {
						metadata: before.metadata,
					}),
			};
			if (Object.keys(previousAttributes).length === 0) {
				return ctx.json(before, { status: 200 });
			}

			const { result: updated, event } = await atomicStateChange(
				ctx.context.adapter,
				internalAdapter,
				{
					execute: () => store.update(ctx.params.id, ctx.body),
					event: (changed) =>
						changed
							? {
									type: EventsEnum.PAYMENT_LINK_UPDATED,
									data: {
										payment_link: changed,
										previous_attributes: previousAttributes,
									},
									object_type: "payment_link",
									object_id: changed.id,
									api_version: ctx.context.version,
									request_id: ctx.context.requestId,
									idempotency_key: generateEventIdempotencyKey(
										EventsEnum.PAYMENT_LINK_UPDATED,
										changed.id,
									),
								}
							: null,
					afterEvent: async ({ result: changed, event }) => {
						if (!changed) return;
						await internalAdapter.createAuditLog({
							action: AuditAction.UPDATE,
							actor_type: AuditActor.API,
							object_type: "payment_link",
							object_id: changed.id,
							changes: { before, after: changed },
							api_version: event.api_version,
							metadata: { request_id: ctx.context.requestId },
						});
					},
				},
			);
			if (!updated) throw linkNotFound(ctx.params.id);

			await runPostCommitEffects(ctx, {
				event,
				scope: "payment_link.update",
				task: async () => {
					emitEvent(ctx.context, {
						type: "payment_link.updated",
						data: buildEventData({
							domain: "payment_link",
							action: "updated",
							resource: updated,
							apiEvent: getApiEventMeta(event),
						}),
					});
				},
			});

			return ctx.json(updated, { status: 200 });
		},
	);

export const listPaymentLinks = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payment_links",
		{
			method: "GET",
			operationId: "listPaymentLinks",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: paymentLinkListRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "List payment links",
					tags: ["Payment Links"],
					description:
						"List payment links, newest first, with an optional active filter and cursor-based pagination.",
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
							schema: publicIdOpenApi("plink"),
							description: startingAfterDescription,
						},
						{
							name: "active",
							in: "query",
							required: false,
							schema: {
								type: "string",
								enum: ["true", "false"],
								description: "Filter by active state.",
							},
						},
					],
					responses: {
						"200": {
							description: "A paginated list of payment links",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											object: { type: "string", enum: ["list"] },
											data: {
												type: "array",
												items: paymentLinkSchemaOpenApi,
											},
											has_more: { type: "boolean" },
											url: { type: "string" },
										},
										required: ["object", "data", "has_more", "url"],
									},
									example: {
										object: "list",
										data: [paymentLinkExample],
										has_more: false,
										url: "/v1/payment_links",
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
										["VALIDATION_ERROR"],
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
		async (ctx) =>
			ctx.json(
				await paymentLinkStore(ctx.context.adapter).list({
					limit: ctx.query.limit,
					active: ctx.query.active,
					startingAfter: ctx.query.starting_after,
				}),
				{ status: 200 },
			),
	);

export const retrievePaymentLinkByPublicToken = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payment_links/public/:token",
		{
			method: "GET",
			operationId: "retrievePaymentLinkByPublicToken",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: paymentLinkTokenRequestSchema,
			metadata: {
				public: true,
				openapi: openapi({
					summary: "Retrieve a link by token",
					tags: ["Payment Links"],
					description:
						"Retrieve a payment link by its public token, for the merchant page that sells it. Each line shows the product name, price type, billing interval, unit price, quantity and line total. amount_total is null when a line has tiered or volume pricing. Metadata, URLs and the test clock are not returned.",
					parameters: [tokenParameter],
					responses: {
						"200": {
							description: "Payment link",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											object: { type: "string", enum: ["payment_link"] },
											token: { type: "string" },
											mode: {
												type: "string",
												enum: ["PAYMENT", "SUBSCRIPTION"],
											},
											active: { type: "boolean" },
											allow_promotion_codes: { type: "boolean" },
											trial_period_days: { type: "integer", nullable: true },
											line_items: {
												type: "array",
												items: {
													type: "object",
													properties: {
														price_id: publicIdOpenApi("price"),
														quantity: { type: "integer", minimum: 1 },
														description: { type: "string" },
														type: {
															type: "string",
															enum: ["ONE_TIME", "RECURRING", "METERED"],
														},
														billing_interval: {
															type: "string",
															nullable: true,
														},
														billing_interval_count: {
															type: "integer",
															nullable: true,
														},
														unit_amount: { type: "integer", nullable: true },
														amount: { type: "integer", nullable: true },
													},
													required: [
														"price_id",
														"quantity",
														"description",
														"type",
														"billing_interval",
														"billing_interval_count",
														"unit_amount",
														"amount",
													],
												},
											},
											currency: { type: "string", nullable: true },
											amount_total: { type: "integer", nullable: true },
										},
										required: [
											"object",
											"token",
											"mode",
											"active",
											"allow_promotion_codes",
											"trial_period_days",
											"line_items",
											"currency",
											"amount_total",
										],
									},
									example: paymentLinkPublicExample,
								},
							},
						},
						"400": errorResponse("The link sells an archived price", [
							"PRICE_NOT_ACTIVE",
						]),
						"403": originForbiddenResponse,
						"404": errorResponse("Payment link not found", [
							"PAYMENT_LINK_NOT_FOUND",
						]),
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { token } = ctx.params;
			const { internalAdapter } = ctx.context;
			const link = await paymentLinkStore(ctx.context.adapter).findByToken(
				token,
			);
			if (!link) throw linkNotFound(token);

			const lineItems: PaymentLinkPublicResponse["line_items"] = [];
			for (const item of paymentLinkLineItems(link)) {
				const price = await internalAdapter.findPriceById(item.price_id, {
					includeArchived: true,
				});
				if (!price) {
					throw new Error(
						`Payment link ${link.id} names missing price ${item.price_id}`,
					);
				}
				if (priceAvailability(price) === "archived") {
					throw new ApiError(
						`Price '${item.price_id}' is not active`,
						"PRICE_NOT_ACTIVE",
						400,
					);
				}
				const product = await internalAdapter.findProductById(price.product_id);
				const resolved = await findPriceAmountIn(
					ctx.context.adapter,
					price.id,
					link.currency,
				);
				const unitAmount =
					resolved?.kind === "unit" ? resolved.unit_amount : null;
				lineItems.push({
					price_id: price.id,
					quantity: item.quantity,
					description: product?.name ?? price.id,
					type: price.type,
					billing_interval: price.billing_interval,
					billing_interval_count: price.billing_interval_count,
					unit_amount: unitAmount,
					amount: unitAmount === null ? null : unitAmount * item.quantity,
				});
			}
			const amounts = lineItems.map((line) => line.amount);
			const amountTotal = amounts.every((amount) => amount !== null)
				? amounts.reduce<number>((sum, amount) => sum + (amount ?? 0), 0)
				: null;

			return ctx.json(
				{
					object: "payment_link",
					token: link.public_token,
					mode: link.mode as PaymentLinkPublicResponse["mode"],
					active: link.active,
					allow_promotion_codes: link.allow_promotion_codes,
					trial_period_days: link.trial_period_days ?? null,
					line_items: lineItems,
					currency: link.currency,
					amount_total: amountTotal,
				} satisfies PaymentLinkPublicResponse,
				{ status: 200 },
			);
		},
	);

export const createPaymentLinkSession = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/payment_links/public/:token/sessions",
		{
			method: "POST",
			operationId: "createPaymentLinkSession",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			params: paymentLinkTokenRequestSchema,
			body: paymentLinkVisitRequestSchema,
			metadata: {
				public: true,
				openapi: openapi({
					summary: "Open a session from a link",
					tags: ["Payment Links"],
					description:
						"Open a new checkout session from an active payment link for a visitor's email. Each session creates a new customer with the given name, even when another customer already has the email. When the session expires, that customer is deleted if it has no payment and no other session. A merchant that sells to an existing customer creates the session with POST /checkout/sessions and customer_id. The response holds the session's public_token and checkout page url; POST /checkout/sessions/public/{token}/pay charges it.",
					parameters: [tokenParameter],
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										email: {
											type: "string",
											format: "email",
											maxLength: 255,
											description: "Visitor's email address.",
										},
										name: {
											type: "string",
											maxLength: 255,
											description: "Visitor's name, saved on a new customer.",
										},
									},
									required: ["email"],
								},
								example: {
									email: "wanjiru@example.co.ke",
									name: "Wanjiru Kamau",
								},
							},
						},
					},
					responses: {
						"201": {
							description: "Checkout session opened",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											object: {
												type: "string",
												enum: ["checkout_session"],
											},
											id: publicIdOpenApi("cs"),
											public_token: { type: "string", nullable: true },
											url: { type: "string", nullable: true },
											payment_link_id: publicIdOpenApi("plink"),
										},
										required: [
											"object",
											"id",
											"public_token",
											"url",
											"payment_link_id",
										],
									},
									example: paymentLinkVisitExample,
								},
							},
						},
						"400": {
							description:
								"Invalid request body, the link sells an inactive price or a price of an inactive product, or the link's test clock holds 100 customers",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"PRICE_NOT_ACTIVE",
											"PRODUCT_NOT_ACTIVE",
											"TEST_CLOCK_CUSTOMER_LIMIT",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": errorResponse(
							"Payment link not found, or its test clock is gone or test clocks are turned off",
							[
								"PAYMENT_LINK_NOT_FOUND",
								"TEST_CLOCK_NOT_FOUND",
								"TEST_CLOCKS_DISABLED",
							],
						),
						"409": errorResponse(
							"Payment link is inactive, past its end date, or sold out",
							[
								"PAYMENT_LINK_INACTIVE",
								"PAYMENT_LINK_ENDED",
								"PAYMENT_LINK_SOLD_OUT",
							],
						),
						"415": unsupportedMediaTypeResponse,
						"429": rateLimitResponse,
						"500": transactionalInternalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { token } = ctx.params;
			const link = await paymentLinkStore(ctx.context.adapter).findByToken(
				token,
			);
			if (!link) throw linkNotFound(token);
			if (!link.active) {
				throw new ApiError(
					"This payment link is inactive and opens no new checkout sessions.",
					"PAYMENT_LINK_INACTIVE",
					409,
				);
			}
			if (link.ends_at && link.ends_at.getTime() <= realClock.now().getTime()) {
				throw new ApiError(
					"This payment link is past its end date and opens no new checkout sessions.",
					"PAYMENT_LINK_ENDED",
					409,
				);
			}
			for (const item of paymentLinkLineItems(link)) {
				const price = await ctx.context.internalAdapter.findPriceById(
					item.price_id,
					{ includeArchived: true },
				);
				if (price) {
					await refuseUnsellablePrice(
						ctx.context.internalAdapter,
						price.id,
						price,
					);
				}
			}

			const session = await openPaymentLinkCheckoutSession(ctx, link, {
				email: ctx.body.email,
				name: ctx.body.name ?? null,
			});

			return ctx.json(
				{
					object: "checkout_session",
					id: session.id,
					public_token: session.public_token,
					url: session.url,
					payment_link_id: paymentLinkResponse(link).id,
				} satisfies PaymentLinkVisitResponse,
				{ status: 201 },
			);
		},
	);
