import {
	ApiError,
	PAY_LINK_PROMPT_PENDING_GUIDANCE,
	PAY_LINK_UNAVAILABLE_REASONS,
	type PayLinkUnavailableReason,
	payLinkUnavailableGuidance,
} from "@senly/errors";
import {
	AuditAction,
	AuditActor,
	EventsEnum,
	InvoiceStatus,
} from "@senly/shared";
import * as z from "zod";

import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import {
	type BetterCallOpenAPISchema,
	idempotencyKeyParameter,
	openapi,
	type SenlyOpenAPIMediaType,
} from "@/core/api/utils/openapi";
import { errorSchema } from "@/core/api/utils/openapi-responses";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { now, runWithClock } from "@/core/context/clock";
import { readIdempotencyKey, violatesConstraint } from "@/core/idempotency";
import { requireInvoicePaymentAmount } from "@/core/invoices/partial-payments";
import {
	type CanceledInvoicePaymentIntent,
	cancelUnsentPaymentIntentInTransaction,
	runCanceledInvoicePaymentIntentEffects,
} from "@/core/invoices/void-invoice";
import {
	confirmAccount,
	prepareConfirmRoute,
	resolveConfirm,
	type WirePaymentMethod,
} from "@/core/payments/attempts/resolve-confirm";
import { enqueueAttemptSendOrFail } from "@/core/payments/attempts/send-attempt";
import { filterBuyerPaymentOptions } from "@/core/payments/observe/network-availability";
import { paymentLines } from "@/core/payments/payment-line";
import { normalizePromptPhone } from "@/core/payments/phone";
import { consumePhonePromptAllowance } from "@/core/payments/phone-prompt-limit";
import { maskPhoneNumber } from "@/core/payments/progress-events";
import { storedPhone } from "@/core/payments/stored-phone";
import { promptProvider } from "@/core/providers/catalog";
import type { Catalog } from "@/core/providers/types";
import { scheduleAttemptExpireJob } from "@/core/queue/queues/jobs";
import type {
	BuyerReportTransactionRequest,
	InvoiceResponse,
} from "@/core/schemas";
import { buyerReportTransactionRequestSchema } from "@/core/schemas";
import { payerHash } from "@/core/security/instance-key";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type { RateLimiters } from "@/core/types/redis";
import type { Metadata } from "@/core/utils/metadata";

import { createPaymentEndpoint } from "../..";
import { hostedInvoiceInput } from "../checkout-sessions/configured";
import {
	BUYER_ATTEMPT_POLL_LIMIT,
	type BuyerPayRequestBody,
	buildBuyerPaymentOptions,
	buyerAttemptResponse,
	enforceAttemptRateLimit,
	hashBuyerToken,
	latestBuyerAttemptForIntent,
	parseExplicitBuyerPaymentMethod,
	reportBuyerTransaction,
	runWithOptionalBuyerIdempotency,
} from "./buyer-views";
import {
	hostedInvoiceOptions,
	payHostedInvoice,
	paymentAttemptInProgress,
} from "./hosted";
import {
	isPromptInFlight,
	OPEN_PAYMENT_INTENT_STATUSES,
	type PayRouteContext,
	paymentPromptLimitResponse,
	refusePromptOnOtherPhone,
	requirePaymentPhoneNumber,
	requirePayQueues,
} from "./link-payment";

const payLinkRequestBody = {
	content: {
		"application/json": {
			schema: {
				type: "object",
				properties: {
					payment_method: {
						oneOf: [
							{
								type: "object",
								properties: {
									type: { type: "string", enum: ["mobile_money"] },
									network: { type: "string" },
									phone: { type: "string" },
								},
								required: ["type", "network", "phone"],
							},
							{
								type: "object",
								properties: {
									type: { type: "string", enum: ["stablecoin"] },
									network: { type: "string" },
									asset: { type: "string" },
								},
								required: ["type", "network", "asset"],
							},
							{
								type: "object",
								properties: {
									id: { type: "string" },
								},
								required: ["id"],
							},
						],
						description: "Payment method selection for this invoice payment.",
					},
					phone_number: {
						type: "string",
						description:
							"Mobile money phone number when payment_method is omitted.",
					},
					amount: {
						type: "integer",
						minimum: 1,
						description:
							"Amount to pay in minor units. Defaults to amount_due. A smaller amount pays part of the invoice.",
					},
				},
			},
		},
	},
} satisfies { content: { "application/json": SenlyOpenAPIMediaType } };

export const payLinkErrorResponse = (
	description: string,
	codes: string[],
	opts?: { refusal?: boolean },
) => ({
	description,
	headers: { ...commonHeaders },
	content: {
		"application/json": {
			schema: opts?.refusal
				? errorSchema("invalid_request_error", codes, {
						context: payLinkRefusalContextOpenApi,
					})
				: errorSchema("invalid_request_error", codes),
		},
	},
});

const payLinkRefusalContextOpenApi: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		reason: {
			type: "string",
			enum: [...PAY_LINK_UNAVAILABLE_REASONS],
		},
		phone: {
			type: "string",
			description:
				"The phone holding the open prompt, masked as 07••••3813, for PAYMENT_IN_PROGRESS",
		},
	},
};

const notFoundTokenResponse = payLinkErrorResponse(
	"No invoice matches this payment token",
	["PAYMENT_LINK_NOT_FOUND"],
);

const unavailableTokenResponse = payLinkErrorResponse(
	"The invoice is paid, void or not finalized; context.reason names which",
	["PAYMENT_LINK_UNAVAILABLE"],
	{ refusal: true },
);

export const unavailableReason = (status: string): PayLinkUnavailableReason => {
	switch (status) {
		case InvoiceStatus.PAID:
			return "paid";
		case InvoiceStatus.VOID:
			return "void";
		default:
			return "draft";
	}
};

const REFUSAL_MESSAGE: Record<PayLinkUnavailableReason, string> = {
	paid: "This invoice is already paid.",
	void: "This invoice is void.",
	draft: "This invoice is not finalized yet.",
	nothing_due: "This invoice has nothing due.",
};

export const payLinkRefusal = (
	reason: PayLinkUnavailableReason,
	code: string,
	status: 400 | 410,
): ApiError => {
	const error = new ApiError(REFUSAL_MESSAGE[reason], code, status, {
		reason,
	});
	error.guidance = payLinkUnavailableGuidance(reason);
	return error;
};

const requirePayableInvoiceByToken = async (
	ctx: PayRouteContext,
	token: string,
) => {
	const invoice =
		await ctx.context.internalAdapter.findInvoiceByPaymentToken(token);

	if (!invoice) {
		throw new ApiError(
			"This payment link is invalid.",
			"PAYMENT_LINK_NOT_FOUND",
			404,
		);
	}

	if (invoice.status === InvoiceStatus.OPEN) {
		return { ...invoice, status: InvoiceStatus.OPEN as const };
	}
	if (invoice.status === InvoiceStatus.UNCOLLECTIBLE) {
		return { ...invoice, status: InvoiceStatus.UNCOLLECTIBLE as const };
	}

	throw payLinkRefusal(
		unavailableReason(invoice.status),
		"PAYMENT_LINK_UNAVAILABLE",
		410,
	);
};

export const retrievePaymentByToken = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/pay/:token",
		{
			method: "GET",
			operationId: "retrievePaymentByToken",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			metadata: {
				public: true,
				$Infer: { body: {} },
				openapi: openapi({
					summary: "Retrieve a payment link",
					tags: ["Pay"],
					description:
						"Retrieve the customer-safe summary for a hosted payment page by its public payment token.",
					responses: {
						"200": {
							description: "Payment summary retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											object: { type: "string", enum: ["payment_link"] },
											invoice_number: { type: "string" },
											amount_due: {
												type: "integer",
												description:
													"Amount due in the smallest currency unit.",
											},
											currency: { type: "string" },
											status: {
												type: "string",
												enum: ["OPEN", "UNCOLLECTIBLE"],
											},
											merchant: {
												type: "object",
												properties: { name: { type: "string" } },
												required: ["name"],
											},
											payments: {
												type: "array",
												items: {
													type: "object",
													properties: {
														text: { type: "string" },
														amount: { type: "integer" },
														currency: { type: "string" },
														paid_at: {
															type: "integer",
															nullable: true,
														},
													},
													required: ["text", "amount", "currency", "paid_at"],
												},
											},
										},
										required: [
											"object",
											"invoice_number",
											"amount_due",
											"currency",
											"status",
											"merchant",
											"payments",
										],
									},
								},
							},
						},
						"404": notFoundTokenResponse,
						"410": unavailableTokenResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { token } = ctx.params;
			const invoice = await requirePayableInvoiceByToken(ctx, token);
			const payments = await paymentLines(ctx.context, invoice);

			return ctx.json(
				{
					object: "payment_link" as const,
					invoice_number: invoice.number,
					amount_due: invoice.amount_due,
					currency: invoice.currency,
					status: invoice.status,
					merchant: { name: ctx.context.appName },
					payments: payments.map((line) => ({
						text: line.text,
						amount: line.amount.amount,
						currency: line.amount.currency,
						paid_at: line.paidAt ?? null,
					})),
				},
				{ status: 200 },
			);
		},
	);

const renewalPhone = async (ctx: PayRouteContext, invoice: InvoiceResponse) => {
	if (!invoice.subscription_id) return null;
	const store = ctx.context.internalAdapter;
	const subscription = await store.findSubscriptionById(
		invoice.subscription_id,
	);
	if (!subscription || subscription.customer_id !== invoice.customer_id)
		return null;
	const methodId =
		subscription.payment_method_id ??
		(await store.findCustomerById(invoice.customer_id))?.default_payment_method;
	if (!methodId) return null;
	const method = await store.findPaymentMethodPayer(methodId);
	if (
		method?.customer_id !== invoice.customer_id ||
		method.payer?.type !== "phone"
	)
		return null;
	const phone = normalizePromptPhone(method.payer.value, invoice.currency);
	if (!phone) return null;
	return {
		id:
			"invoice_phone_" +
			payerHash(ctx.context.secret, {
				type: "invoice-phone",
				value: [invoice.id, method.id, phone].join(":"),
			}),
		phone,
		provider: method.provider,
	};
};

export const retrievePaymentOptionsByToken = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/pay/:token/payment_options",
		{
			method: "GET",
			operationId: "retrievePaymentOptionsByToken",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			metadata: {
				public: true,
				$Infer: { body: {} },
				openapi: openapi({
					summary: "Retrieve payment options for an invoice link",
					tags: ["Pay"],
					description:
						"Return the buyer-safe payment methods available for an open or uncollectible invoice along with its authoritative totals and currency.",
					responses: {
						"200": {
							description: "Payment options retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										$ref: "#/components/schemas/BuyerPaymentOptionsResponse",
									},
								},
							},
						},
						"404": notFoundTokenResponse,
						"410": unavailableTokenResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const invoice = await requirePayableInvoiceByToken(ctx, ctx.params.token);
			const router = ctx.context.paymentRegistry.router();
			const testClock = Boolean(invoice.test_clock_id);
			const options = await filterBuyerPaymentOptions(
				ctx.context,
				router,
				buildBuyerPaymentOptions(
					router,
					{
						currency: invoice.currency,
						alternateCurrencies: [],
						testClock,
					},
					{
						walletConnectProjectId: ctx.context.options.walletConnectProjectId,
					},
				),
				{ testClock },
			);
			const hosted = await hostedInvoiceOptions(ctx.context, invoice);
			if (hosted.options.length || hosted.pending)
				ctx.setHeader("Cache-Control", "no-store");
			const mobile = options.find((option) => option.type === "mobile_money");
			const saved = mobile ? await renewalPhone(ctx, invoice) : null;
			const prefill =
				invoice.subscription_id && mobile
					? {
							contact: [
								invoice.customer_name
									?.split(/\s+/)
									.filter(Boolean)
									.map((part) => part.slice(0, 1) + "•••")
									.join(" "),
								invoice.customer_email
									? invoice.customer_email.slice(0, 1) + "•••@•••"
									: null,
							]
								.filter(Boolean)
								.join(" · "),
							saved_method: saved
								? {
										id: saved.id,
										label: mobile.networks[0]?.name ?? "Mobile money",
										detail: maskPhoneNumber(saved.phone),
									}
								: undefined,
						}
					: undefined;
			return ctx.json(
				{
					object: "payment_options" as const,
					prefill,
					currency: invoice.currency,
					amount_subtotal: invoice.subtotal,
					amount_discount: invoice.discount,
					amount_tax: invoice.tax,
					amount_total: invoice.amount_due,
					line_items: invoice.lines.map((line) => ({
						price_id: line.price_id ?? null,
						description: line.description,
						quantity: line.quantity,
						unit_amount: line.unit_amount,
						amount: line.amount,
						discount_amount: 0,
						tax_amount: 0,
					})),
					options: [...options, ...hosted.options],
					...(hosted.pending && { pending: hosted.pending }),
				},
				{ status: 200 },
			);
		},
	);

export const retrievePaymentAttemptByToken = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/pay/:token/attempt",
		{
			method: "GET",
			operationId: "retrievePaymentAttemptByToken",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			metadata: {
				public: true,
				$Infer: { body: {} },
				openapi: openapi({
					summary: "Retrieve the latest payment attempt for an invoice link",
					tags: ["Pay"],
					description:
						"Return the buyer-safe view of the latest payment attempt for an invoice payment token. Sends an ETag header and answers 304 Not Modified when If-None-Match matches.",
					responses: {
						"200": {
							description: "Payment attempt view retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										$ref: "#/components/schemas/BuyerAttemptViewResponse",
									},
								},
							},
						},
						"304": {
							description: "Attempt view has not changed since the ETag",
							headers: { ...commonHeaders },
						},
						"404": notFoundTokenResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const invoice =
				await ctx.context.internalAdapter.findInvoiceByPaymentToken(
					ctx.params.token,
				);
			if (!invoice) {
				throw new ApiError(
					"This payment link is invalid.",
					"PAYMENT_LINK_NOT_FOUND",
					404,
				);
			}
			return await runWithClock(
				await resolveRowClock(
					ctx.context.internalAdapter,
					invoice.test_clock_id,
				),
				async () => {
					const { record, view } = await latestBuyerAttemptForIntent(
						ctx.context,
						invoice.payment_intent_id,
						{ testClock: Boolean(invoice.test_clock_id) },
					);
					await enforceAttemptRateLimit(
						ctx,
						"buyer_attempt_poll",
						record?.id ?? `pay:${invoice.id}`,
						BUYER_ATTEMPT_POLL_LIMIT,
					);
					return buyerAttemptResponse(ctx.request, view);
				},
			);
		},
	);

export const reportPaymentTransactionByToken = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/pay/:token/attempt/report_transaction",
		{
			method: "POST",
			operationId: "reportPaymentTransactionByToken",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: buyerReportTransactionRequestSchema,
			metadata: {
				public: true,
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { body: {} as BuyerReportTransactionRequest },
				openapi: openapi({
					summary: "Report a transaction reference for an invoice link attempt",
					tags: ["Pay"],
					description:
						"Accept a buyer-supplied transaction reference to trigger verification against a live attempt. Always returns 202 without disclosing whether a transaction matched.",
					responses: {
						"202": {
							description: "Transaction report accepted",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										$ref: "#/components/schemas/BuyerReportTransactionResponse",
									},
								},
							},
						},
					},
				}),
			},
		},
		async (ctx) => {
			const invoice =
				await ctx.context.internalAdapter.findInvoiceByPaymentToken(
					ctx.params.token,
				);
			const result = await reportBuyerTransaction(ctx, {
				bucketKey: invoice
					? `pay:${invoice.id}`
					: `pay:tok:${hashBuyerToken(ctx.params.token)}`,
				paymentIntentId: invoice?.payment_intent_id ?? null,
				attemptId: ctx.body.attempt_id,
				txId: ctx.body.tx_id,
				payerAddress: ctx.body.payer_address,
			});
			return ctx.json(result, { status: 202 });
		},
	);

const phoneInputSchema = z.string();

const parseBuyerPaymentMethod = (
	body: BuyerPayRequestBody | undefined,
	currency: string,
	catalog: Catalog,
	testClockId: string | null,
): WirePaymentMethod => {
	const explicit = parseExplicitBuyerPaymentMethod(body);
	if (explicit !== null) return explicit;
	const phone = requirePaymentPhoneNumber(
		{ phone_number: body?.phone_number },
		currency,
		catalog,
		testClockId,
	);
	return { provider: promptProvider(currency, catalog, testClockId), phone };
};

const hostedRequest = z.object({
	selection: z.object({ type: hostedInvoiceInput.shape.selection.shape.type }),
});

export const initiatePaymentByToken = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/pay/:token",
		{
			method: "POST",
			operationId: "initiatePaymentByToken",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			metadata: {
				public: true,
				$Infer: {
					// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
					body: {} as BuyerPayRequestBody,
				},
				openapi: openapi({
					summary: "Initiate a link payment",
					tags: ["Pay"],
					description:
						"Initiate a payment for an open or uncollectible invoice by its public payment token using the chosen payment_method.",
					parameters: [idempotencyKeyParameter(false)],
					requestBody: payLinkRequestBody,
					responses: {
						"202": {
							description:
								"Payment attempt started; poll the attempt endpoint for status",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											object: { type: "string", enum: ["payment_attempt"] },
											status: { type: "string", enum: ["pending"] },
											invoice_status: {
												type: "string",
												enum: ["OPEN", "UNCOLLECTIBLE"],
											},
											payment_attempt: {
												type: "object",
												nullable: true,
												description:
													"Buyer-safe view of the latest payment attempt.",
											},
										},
										required: [
											"object",
											"status",
											"invoice_status",
											"payment_attempt",
										],
									},
								},
							},
						},
						"400": payLinkErrorResponse(
							"Invalid payment details, the invoice has nothing due, the amount is not valid for the chosen payment method, or the payment method or network is unavailable",
							[
								"PHONE_NUMBER_REQUIRED",
								"INVALID_PHONE_NUMBER",
								"INVALID_PAYMENT_METHOD",
								"PAYMENT_OPTION_UNAVAILABLE",
								"IDEMPOTENCY_KEY_REQUIRED",
								"IDEMPOTENCY_KEY_TOO_LONG",
								"INVOICE_NOT_PAYABLE",
								"INVALID_AMOUNT",
								"INVOICE_PAYMENT_AMOUNT_INVALID",
								"PAYMENT_AMOUNT_EXCEEDS_LIMIT",
								"PAYMENT_METHOD_INACTIVE",
								"PAYMENT_NETWORK_UNAVAILABLE",
								"PAYMENT_METHOD_NOT_SUPPORTED_FOR_INVOICE",
								"PAYMENT_PAYER_INVALID",
							],
							{ refusal: true },
						),
						"404": payLinkErrorResponse(
							"No invoice matches this payment token, or the saved payment method was not found",
							["PAYMENT_LINK_NOT_FOUND", "PAYMENT_METHOD_NOT_FOUND"],
						),
						"409": payLinkErrorResponse(
							"A prompt is already waiting on another phone, or the invoice changed while the payment was starting",
							[
								"PAYMENT_IN_PROGRESS",
								"PAYMENT_INTENT_ALREADY_PROCESSING",
								"IDEMPOTENCY_KEY_REUSE",
							],
							{ refusal: true },
						),
						"410": unavailableTokenResponse,
						"422": payLinkErrorResponse(
							"The amount is above amount_due, off the currency step, below the minimum, or less than amount_due on an invoice that takes only full payments",
							["INVOICE_PAYMENT_AMOUNT_INVALID"],
							{ refusal: true },
						),
						"429": paymentPromptLimitResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const invoice = await requirePayableInvoiceByToken(ctx, ctx.params.token);
			if (hostedRequest.safeParse(ctx.body).success) {
				const input = hostedInvoiceInput.safeParse(ctx.body);
				if (!input.success)
					throw new ApiError(
						"Invalid hosted payment selection.",
						"INVALID_PAYMENT_METHOD",
						400,
					);
				ctx.setHeader("Cache-Control", "no-store");
				const payment = await payHostedInvoice(
					ctx.context,
					invoice,
					{ id: input.data.selection.id, customer: input.data.customer },
					readIdempotencyKey(ctx) ?? undefined,
					ctx.context.requestId ?? undefined,
				);
				return ctx.json(
					{ object: "payment_attempt" as const, ...payment },
					{ status: payment.status === "pending" ? 202 : 200 },
				);
			}
			const paymentMethod = parseBuyerPaymentMethod(
				ctx.body,
				invoice.currency,
				ctx.context.paymentRegistry.catalog,
				invoice.test_clock_id,
			);
			const outcome = await runWithOptionalBuyerIdempotency(
				ctx,
				{
					scope: `pay.token:${invoice.id}`,
					request: ctx.body ?? {},
				},
				async () => {
					let selected = paymentMethod;
					if (
						"id" in paymentMethod &&
						paymentMethod.id.startsWith("invoice_phone_")
					) {
						const saved = await renewalPhone(ctx, invoice);
						if (!saved || saved.id !== paymentMethod.id)
							throw new ApiError(
								"Payment method not found",
								"PAYMENT_METHOD_NOT_FOUND",
								404,
							);
						selected = { provider: saved.provider, phone: saved.phone };
					}
					const body = await startInvoiceTokenPayment(ctx, invoice, selected, {
						amount: ctx.body?.amount,
						scope: "pay.token.initiate",
					});
					return { body, status: 202 };
				},
			);
			return ctx.json(outcome.body, { status: outcome.status });
		},
	);

const normalizeStoredPhone = (
	route: Awaited<ReturnType<typeof resolveConfirm>>,
): string | null =>
	route.network.payer.type === "phone" && route.payer !== null
		? (storedPhone(route.payer) ?? route.payer)
		: null;

const routeNextActionType = (
	route: Awaited<ReturnType<typeof resolveConfirm>>,
	nextAction?: { type: string } | null,
): string | null =>
	nextAction?.type ??
	route.prepared?.nextAction.type ??
	(route.flow === "PUSH_PROMPT" ? "approve_on_phone" : null);

export const startInvoiceTokenPayment = async (
	ctx: PayRouteContext,
	invoice: InvoiceResponse,
	paymentMethodInput: WirePaymentMethod | string,
	options: {
		amount?: unknown;
		scope: string;
		audit?: { actor_id: string; metadata: Metadata };
	},
) => {
	const phoneInput = phoneInputSchema.safeParse(paymentMethodInput);
	// SAFETY: phoneInputSchema.safeParse handles every string input, leaving only WirePaymentMethod.
	const paymentMethod: WirePaymentMethod = phoneInput.success
		? {
				provider: promptProvider(
					invoice.currency,
					ctx.context.paymentRegistry.catalog,
					invoice.test_clock_id,
				),
				phone: phoneInput.data,
			}
		: (paymentMethodInput as WirePaymentMethod);

	if (invoice.amount_due <= 0) {
		throw payLinkRefusal("nothing_due", "INVOICE_NOT_PAYABLE", 400);
	}

	const initialChargeAmount = requireInvoicePaymentAmount(
		ctx.context.options,
		invoice,
		options.amount,
		ctx.context.paymentRegistry.router().amountRules(invoice.currency),
	);
	const initialRoute = await resolveConfirm(ctx.context, {
		intent: {
			id: null,
			customer_id: invoice.customer_id,
			amount: initialChargeAmount,
			currency: invoice.currency,
			test_clock_id: invoice.test_clock_id,
		},
		paymentMethod,
		audience: "buyer",
		prepare: false,
	});
	const initialPromptPhone = normalizeStoredPhone(initialRoute);
	const initialSendsPhonePrompt =
		routeNextActionType(initialRoute) === "approve_on_phone";

	const promptPending = {
		noun: "invoice",
		guidance: PAY_LINK_PROMPT_PENDING_GUIDANCE,
	};

	const pendingResponse = async (paymentIntentId: string | null) => {
		const { view } = await latestBuyerAttemptForIntent(
			ctx.context,
			paymentIntentId,
			{ testClock: Boolean(invoice.test_clock_id) },
		);
		if (view?.type === "hosted") throw paymentAttemptInProgress();
		return {
			object: "payment_attempt" as const,
			status: "pending" as const,
			invoice_status: invoice.status,
			payment_attempt: view,
		};
	};

	const existingPaymentIntent = invoice.payment_intent_id
		? await ctx.context.internalAdapter.findPaymentIntentById(
				invoice.payment_intent_id,
			)
		: null;

	const checkedAt = now().getTime();
	if (
		existingPaymentIntent &&
		(await isPromptInFlight(
			ctx.context.internalAdapter,
			existingPaymentIntent,
			checkedAt,
		))
	) {
		if (!initialSendsPhonePrompt) {
			throw paymentAttemptInProgress();
		}
		if (initialPromptPhone) {
			await refusePromptOnOtherPhone(
				ctx.context.internalAdapter,
				existingPaymentIntent,
				initialPromptPhone,
				promptPending,
			);
		}
		return pendingResponse(existingPaymentIntent.id);
	}

	const queues = initialSendsPhonePrompt ? requirePayQueues(ctx) : null;
	const { internalAdapter } = ctx.context;
	const requestId = ctx.context.requestId;

	const attempt = await atomicStateChange(
		ctx.context.adapter,
		internalAdapter,
		{
			requireTransaction: true,
			execute: async () => {
				await internalAdapter.lockInvoiceWithOwners(invoice.id);
				const current = await internalAdapter.findInvoiceById(invoice.id);
				if (
					!current ||
					(current.status !== InvoiceStatus.OPEN &&
						current.status !== InvoiceStatus.UNCOLLECTIBLE)
				) {
					throw payLinkRefusal(
						unavailableReason(current?.status ?? InvoiceStatus.DRAFT),
						"PAYMENT_LINK_UNAVAILABLE",
						410,
					);
				}
				if (current.amount_due <= 0) {
					throw payLinkRefusal("nothing_due", "INVOICE_NOT_PAYABLE", 400);
				}
				const chargeAmount = requireInvoicePaymentAmount(
					ctx.context.options,
					current,
					options.amount,
					ctx.context.paymentRegistry.router().amountRules(current.currency),
				);

				const open = (
					await internalAdapter.findPaymentIntentsByInvoice(invoice.id)
				).filter((intent) => OPEN_PAYMENT_INTENT_STATUSES.has(intent.status));
				let inFlight: (typeof open)[number] | undefined;
				for (const intent of open) {
					if (await isPromptInFlight(internalAdapter, intent, checkedAt)) {
						inFlight = intent;
						break;
					}
				}
				if (inFlight) {
					if (!initialSendsPhonePrompt) {
						throw paymentAttemptInProgress();
					}
					return { kind: "pending" as const, intent: inFlight };
				}

				const superseded: CanceledInvoicePaymentIntent[] = [];
				for (const intent of open) {
					const canceled = await cancelUnsentPaymentIntentInTransaction(
						ctx.context,
						intent,
						{
							apiVersion: ctx.context.version,
							requestId,
							audit: {
								actor_type: AuditActor.API,
								metadata: { request_id: requestId ?? null },
							},
						},
						"payment_superseded",
					);
					if (!canceled) throw paymentAttemptInProgress();
					superseded.push(canceled);
				}

				const route =
					chargeAmount === initialChargeAmount &&
					current.currency === invoice.currency &&
					current.customer_id === invoice.customer_id &&
					current.test_clock_id === invoice.test_clock_id
						? initialRoute
						: await resolveConfirm(ctx.context, {
								intent: {
									id: null,
									customer_id: current.customer_id,
									amount: chargeAmount,
									currency: current.currency,
									test_clock_id: current.test_clock_id,
								},
								paymentMethod,
								audience: "buyer",
								prepare: false,
							});
				const promptPhone = normalizeStoredPhone(route);
				const intentInput: Parameters<
					typeof internalAdapter.createPaymentIntent
				>[0] = {
					amount: chargeAmount,
					currency: current.currency,
					customer_id: current.customer_id,
					provider: route.provider,
					description:
						current.description ?? `Payment for invoice ${current.number}`,
					invoice_id: current.id,
					subscription_id: current.subscription_id ?? undefined,
				};
				if (promptPhone) {
					intentInput.phone_number = promptPhone;
				}
				const created = await internalAdapter.createPaymentIntent(intentInput);
				const prepared = prepareConfirmRoute(route, {
					id: created.id,
					amount: chargeAmount,
					currency: current.currency,
				});
				const preparedAttempt = {
					provider: route.provider,
					network: route.network.id,
					flow: route.flow,
					asset_id: route.asset.id,
					asset_symbol: route.asset.symbol,
					asset_decimals: route.asset.decimals,
					asset_unit: route.asset.unit,
					asset_amount: prepared?.amount ?? BigInt(chargeAmount),
					expected_amount: prepared?.expectedAmount,
					asset_offset: prepared?.offset,
					account: confirmAccount(route, prepared),
					payer_type:
						route.payer !== null &&
						(route.network.payer.type === "phone" ||
							route.network.payer.type === "address")
							? route.network.payer.type
							: null,
					payer_identifier: route.payer,
					next_action: prepared?.nextAction ?? null,
					match_keys: prepared?.matchKeys,
				};
				await internalAdapter.updateInvoice(current.id, {
					payment_intent_id: created.id,
				});
				const confirmed = await internalAdapter.confirmPaymentIntent(
					created.id,
					undefined,
					{ prepared: preparedAttempt },
				);
				if (!confirmed) throw paymentAttemptInProgress();

				return {
					kind: "created" as const,
					created,
					confirmed,
					superseded,
					previousPaymentIntentId: current.payment_intent_id,
					route,
					preparedAttempt,
					promptPhone,
				};
			},
			event: (result) =>
				result.kind === "created"
					? {
							type: EventsEnum.PAYMENT_INTENT_CREATED,
							data: { payment_intent: result.created },
							object_type: "payment_intent",
							object_id: result.created.id,
							api_version: ctx.context.version,
							request_id: requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.PAYMENT_INTENT_CREATED,
								result.created.id,
							),
						}
					: null,
			afterEvent: async ({ result, event }) => {
				if (result.kind !== "created") return;
				await internalAdapter.createAuditLog({
					action: AuditAction.CREATE,
					actor_type: AuditActor.API,
					object_type: "payment_intent",
					object_id: result.created.id,
					changes: { after: result.created },
					api_version: event.api_version,
					actor_id: options.audit?.actor_id,
					metadata: options.audit?.metadata ?? {
						request_id: requestId ?? null,
					},
				});
				await internalAdapter.createEvent({
					type: EventsEnum.PAYMENT_INTENT_UPDATED,
					data: {
						payment_intent: result.confirmed,
						previous_attributes: { status: result.created.status },
					},
					object_type: "payment_intent",
					object_id: result.confirmed.id,
					api_version: ctx.context.version,
					request_id: requestId,
					idempotency_key: generateEventIdempotencyKey(
						EventsEnum.PAYMENT_INTENT_UPDATED,
						`${result.confirmed.id}:confirmed`,
					),
				});
				await internalAdapter.createAuditLog({
					action: AuditAction.UPDATE,
					actor_type: AuditActor.API,
					object_type: "invoice",
					object_id: invoice.id,
					changes: {
						before: { payment_intent_id: result.previousPaymentIntentId },
						after: { payment_intent_id: result.confirmed.id },
					},
					api_version: event.api_version,
					actor_id: options.audit?.actor_id,
					metadata: options.audit?.metadata ?? {
						request_id: requestId ?? null,
					},
				});
			},
		},
	).then(
		({ result }) => result,
		// STRUCTURAL: promise rejection callbacks receive an unparsed throwable before constraint inspection.
		(error: unknown) => {
			if (violatesConstraint(error, "payment_intent_open_invoice_idx")) {
				return { kind: "conflict" as const };
			}
			throw error;
		},
	);

	if (attempt.kind === "conflict") {
		if (!initialSendsPhonePrompt) {
			throw paymentAttemptInProgress();
		}
		const intents = await internalAdapter.findPaymentIntentsByInvoice(
			invoice.id,
		);
		if (initialPromptPhone) {
			for (const intent of intents) {
				await refusePromptOnOtherPhone(
					internalAdapter,
					intent,
					initialPromptPhone,
					promptPending,
				);
			}
		}
		return pendingResponse(intents.at(-1)?.id ?? invoice.payment_intent_id);
	}
	if (attempt.kind === "pending") {
		if (initialPromptPhone) {
			await refusePromptOnOtherPhone(
				internalAdapter,
				attempt.intent,
				initialPromptPhone,
				promptPending,
			);
		}
		return pendingResponse(attempt.intent.id);
	}
	const confirmedPaymentIntent = attempt.confirmed;

	await runCanceledInvoicePaymentIntentEffects(
		ctx.context,
		attempt.superseded,
		"payment_superseded",
	);

	if (
		routeNextActionType(attempt.route, attempt.preparedAttempt.next_action) ===
		"approve_on_phone"
	) {
		await enqueueAttemptSendOrFail(
			ctx.context,
			queues ?? requirePayQueues(ctx),
			attempt.route,
			confirmedPaymentIntent,
			{
				beforeEnqueue: attempt.promptPhone
					? () =>
							consumePhonePromptAllowance(ctx.context, {
								paymentLinkId: invoice.id,
								phoneNumber: attempt.promptPhone!,
								testClockId: invoice.test_clock_id,
							})
					: undefined,
			},
		);
	} else if (
		attempt.route.flow === "PAYER_TRANSFER" &&
		confirmedPaymentIntent.latest_attempt
	) {
		const payQueues = queues ?? ctx.context.internalQueues;
		if (payQueues) {
			const storedAttempt = await internalAdapter.findPaymentAttempt(
				confirmedPaymentIntent.latest_attempt.id,
			);
			if (storedAttempt?.watch_until) {
				await scheduleAttemptExpireJob(
					payQueues,
					{
						attempt_id: storedAttempt.id,
						network: storedAttempt.network,
					},
					storedAttempt.watch_until,
				);
			}
		}
	}

	await runPostCommitEffects(ctx, {
		event: null,
		scope: options.scope,
		task: async () => {
			emitEvent(ctx.context, {
				type: "invoice.payment_initiated",
				data: buildEventData({
					domain: "invoice",
					action: "payment_initiated",
					resource: invoice,
					details: {
						previousStatus: invoice.status,
						payment_intent_id: confirmedPaymentIntent.id,
						payment_intent_status: confirmedPaymentIntent.status,
					},
				}),
			});
		},
	});

	return pendingResponse(confirmedPaymentIntent.id);
};
