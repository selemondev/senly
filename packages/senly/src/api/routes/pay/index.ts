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
	Currency,
	EventsEnum,
	InvoiceStatus,
	PaymentProviders,
} from "@senly/shared";

import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import {
	type BetterCallOpenAPISchema,
	openapi,
} from "@/core/api/utils/openapi";
import {
	errorSchema,
	internalErrorResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
} from "@/core/api/utils/openapi-responses";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { violatesConstraint } from "@/core/idempotency";
import { initiateProviderPaymentOrFail } from "@/core/payments/initiate-provider-payment";
import { consumeStkPromptAllowance } from "@/core/payments/stk-prompt-limit";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";
import {
	type PayRouteContext,
	paymentPhoneNumberRequestBody,
	paymentPromptLimitResponse,
	refusePromptOnOtherPhone,
	requirePaymentPhoneNumber,
	requirePayQueues,
	RETRYABLE_PRIOR_INTENT_STATUSES,
} from "./link-payment";

const payLinkErrorResponse = (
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

const unavailableReason = (status: string): PayLinkUnavailableReason => {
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

const payLinkRefusal = (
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
				$Infer: { body: {} },
				openapi: openapi({
					summary: "Retrieve a payment link",
					tags: ["Pay"],
					description:
						"Retrieve the customer-safe summary for a hosted payment page by its public payment token.",
					parameters: [
						{
							name: "token",
							in: "path",
							required: true,
							schema: { type: "string" },
						},
					],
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
										},
										required: [
											"object",
											"invoice_number",
											"amount_due",
											"currency",
											"status",
											"merchant",
										],
									},
								},
							},
						},
						"404": notFoundTokenResponse,
						"410": unavailableTokenResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { token } = ctx.params;
			const invoice = await requirePayableInvoiceByToken(ctx, token);

			return ctx.json(
				{
					object: "payment_link" as const,
					invoice_number: invoice.number,
					amount_due: invoice.amount_due,
					currency: invoice.currency,
					status: invoice.status,
					merchant: { name: ctx.context.appName },
				},
				{ status: 200 },
			);
		},
	);

export const retrievePaymentStatusByToken = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/pay/:token/status",
		{
			method: "GET",
			operationId: "retrievePaymentStatusByToken",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			metadata: {
				$Infer: { body: {} },
				openapi: openapi({
					summary: "Retrieve payment link status",
					tags: ["Pay"],
					description:
						"Poll the settlement status of an invoice by its public payment token. Returns the invoice status so the hosted page can detect when an STK push has settled (OPEN -> PAID).",
					parameters: [
						{
							name: "token",
							in: "path",
							required: true,
							schema: { type: "string" },
						},
					],
					responses: {
						"200": {
							description: "Payment status retrieved successfully",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: {
											object: { type: "string", enum: ["payment_status"] },
											invoice_number: { type: "string" },
											status: {
												type: "string",
												enum: [
													"OPEN",
													"PAID",
													"VOID",
													"UNCOLLECTIBLE",
													"DRAFT",
												],
											},
											paid: { type: "boolean" },
										},
										required: ["object", "invoice_number", "status", "paid"],
									},
								},
							},
						},
						"404": notFoundTokenResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { token } = ctx.params;

			const invoice =
				await ctx.context.internalAdapter.findInvoiceByPaymentToken(token);

			if (!invoice) {
				throw new ApiError(
					"This payment link is invalid.",
					"PAYMENT_LINK_NOT_FOUND",
					404,
				);
			}

			return ctx.json(
				{
					object: "payment_status" as const,
					invoice_number: invoice.number,
					status: invoice.status,
					paid: invoice.status === "PAID",
				},
				{ status: 200 },
			);
		},
	);

export const initiatePaymentByToken = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/pay/:token",
		{
			method: "POST",
			operationId: "initiatePaymentByToken",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			metadata: {
				$Infer: {
					body: {} as { phone_number: string },
				},
				openapi: openapi({
					summary: "Initiate a link payment",
					tags: ["Pay"],
					description:
						"Initiate an M-PESA STK push for an open or uncollectible invoice by its public payment token. The supplied phone number is used only for this payment intent and is never saved to the customer profile.",
					parameters: [
						{
							name: "token",
							in: "path",
							required: true,
							schema: { type: "string" },
						},
					],
					requestBody: paymentPhoneNumberRequestBody,
					responses: {
						"202": {
							description: "STK push initiated; poll the status endpoint",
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
										},
										required: ["object", "status", "invoice_status"],
									},
								},
							},
						},
						"400": payLinkErrorResponse(
							"Invalid phone number, the invoice has nothing due, or the amount is above the M-PESA limit",
							[
								"PHONE_NUMBER_REQUIRED",
								"INVALID_PHONE_NUMBER",
								"INVOICE_NOT_PAYABLE",
								"PAYMENT_AMOUNT_EXCEEDS_LIMIT",
							],
							{ refusal: true },
						),
						"404": notFoundTokenResponse,
						"409": payLinkErrorResponse(
							"A prompt is already waiting on another phone, or the invoice changed while the payment was starting",
							["PAYMENT_IN_PROGRESS", "PAYMENT_INTENT_ALREADY_PROCESSING"],
							{ refusal: true },
						),
						"410": unavailableTokenResponse,
						"429": paymentPromptLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { token } = ctx.params;
			const phoneNumber = requirePaymentPhoneNumber(ctx.body);

			const invoice = await requirePayableInvoiceByToken(ctx, token);

			if (invoice.amount_due <= 0) {
				throw payLinkRefusal("nothing_due", "INVOICE_NOT_PAYABLE", 400);
			}

			const promptPending = {
				noun: "invoice",
				guidance: PAY_LINK_PROMPT_PENDING_GUIDANCE,
			};

			const pendingResponse = () =>
				ctx.json(
					{
						object: "payment_attempt" as const,
						status: "pending" as const,
						invoice_status: invoice.status,
					},
					{ status: 202 },
				);

			const existingPaymentIntent = invoice.payment_intent_id
				? await ctx.context.internalAdapter.findPaymentIntentById(
						invoice.payment_intent_id,
					)
				: null;

			if (
				existingPaymentIntent &&
				!RETRYABLE_PRIOR_INTENT_STATUSES.has(existingPaymentIntent.status)
			) {
				refusePromptOnOtherPhone(
					existingPaymentIntent,
					phoneNumber,
					promptPending,
				);
				return pendingResponse();
			}

			const queues = requirePayQueues(ctx);

			let createdPaymentIntent: Awaited<
				ReturnType<typeof ctx.context.internalAdapter.createPaymentIntent>
			>;

			try {
				const { result } = await atomicStateChange(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						execute: async () => {
							const paymentIntent =
								await ctx.context.internalAdapter.createPaymentIntent({
									amount: invoice.amount_due,
									currency: Currency.KES,
									phone_number: phoneNumber,
									customer_id: invoice.customer_id,
									provider: PaymentProviders.DARAJA,
									description:
										invoice.description ??
										`Payment for invoice ${invoice.number}`,
									invoice_id: invoice.id,
									subscription_id: invoice.subscription_id ?? undefined,
								});
							await consumeStkPromptAllowance(ctx.context, {
								paymentLinkId: invoice.id,
								phoneNumber,
								testClockId: paymentIntent.test_clock_id,
							});
							return paymentIntent;
						},
						event: (paymentIntent) => ({
							type: EventsEnum.PAYMENT_INTENT_CREATED,
							data: { payment_intent: paymentIntent },
							object_type: "payment_intent",
							object_id: paymentIntent.id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.PAYMENT_INTENT_CREATED,
								paymentIntent.id,
							),
						}),
						afterEvent: async ({ result: paymentIntent, event }) => {
							await ctx.context.internalAdapter.createAuditLog({
								action: AuditAction.CREATE,
								actor_type: AuditActor.API,
								object_type: "payment_intent",
								object_id: paymentIntent.id,
								changes: { after: paymentIntent },
								api_version: event.api_version,
								metadata: { request_id: ctx.context.requestId },
							});
						},
					},
				);
				createdPaymentIntent = result;
			} catch (error) {
				if (violatesConstraint(error, "payment_intent_open_invoice_idx")) {
					for (const intent of await ctx.context.internalAdapter.findPaymentIntentsByInvoice(
						invoice.id,
					)) {
						refusePromptOnOtherPhone(intent, phoneNumber, promptPending);
					}
					return pendingResponse();
				}
				throw error;
			}

			const { result: confirmedPaymentIntent } = await atomicStateChange(
				ctx.context.adapter,
				ctx.context.internalAdapter,
				{
					execute: async () => {
						await ctx.context.internalAdapter.updateInvoice(invoice.id, {
							payment_intent_id: createdPaymentIntent.id,
						});

						const confirmed =
							await ctx.context.internalAdapter.confirmPaymentIntent(
								createdPaymentIntent.id,
							);

						if (!confirmed) {
							throw new ApiError(
								"This invoice already has a payment attempt in progress.",
								"PAYMENT_INTENT_ALREADY_PROCESSING",
								409,
							);
						}

						return confirmed;
					},
					event: (paymentIntent) => ({
						type: EventsEnum.PAYMENT_INTENT_UPDATED,
						data: {
							payment_intent: paymentIntent,
							previous_attributes: { status: createdPaymentIntent.status },
						},
						object_type: "payment_intent",
						object_id: paymentIntent.id,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.PAYMENT_INTENT_UPDATED,
							`${paymentIntent.id}:confirmed`,
						),
					}),
					afterEvent: async ({ result: paymentIntent, event }) => {
						await ctx.context.internalAdapter.createAuditLog({
							action: AuditAction.UPDATE,
							actor_type: AuditActor.API,
							object_type: "invoice",
							object_id: invoice.id,
							changes: {
								before: { payment_intent_id: invoice.payment_intent_id },
								after: { payment_intent_id: paymentIntent.id },
							},
							api_version: event.api_version,
							metadata: { request_id: ctx.context.requestId },
						});
					},
				},
			);

			await initiateProviderPaymentOrFail(
				ctx.context,
				queues,
				confirmedPaymentIntent,
			);

			await runPostCommitEffects(ctx, {
				event: null,
				scope: "pay.token.initiate",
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

			return pendingResponse();
		},
	);
