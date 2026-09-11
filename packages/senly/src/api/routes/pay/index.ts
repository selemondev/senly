/**
 * Public, token-authenticated payment endpoints backing the hosted
 * `/pay/:token` page for arrears (SEND_INVOICE) invoices collected over email.
 *
 * These routes are deliberately unauthenticated: the `payment_token` minted at
 * finalize IS the bearer capability (mirroring the public checkout-session
 * token routes). They expose only a customer-safe invoice summary and let the
 * payer kick off an M-PESA STK push by supplying a phone number at pay time.
 * The phone is used solely for this payment intent and is never promoted to the
 * customer profile. Settlement (OPEN -> PAID) is automatic on the Daraja
 * callback, so these handlers only create + initiate the payment intent.
 */

import { ApiError } from "@senly/errors";
import {
	AuditAction,
	AuditActor,
	Currency,
	EventsEnum,
	PaymentIntentStatus,
	PaymentProviders,
} from "@senly/shared";

import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { openapi } from "@/core/api/utils/openapi";
import {
	internalErrorResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
} from "@/core/api/utils/openapi-responses";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { initiateProviderPayment } from "@/core/payments/initiate-provider-payment";
import { normalizePhoneNumber } from "@/core/providers/daraja/utils";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

type PayRouteContext = {
	context: PaymentContext & {
		requestId?: string;
		internalQueues?: InternalQueues;
	};
	request?: Request;
};

const requirePayQueues = (ctx: PayRouteContext): InternalQueues => {
	const queues = ctx.context.internalQueues;
	if (!queues) {
		throw new ApiError(
			"Payment queues are not configured",
			"SERVICE_UNAVAILABLE",
			503,
		);
	}
	return queues;
};

// Only a terminally-failed prior intent may be replaced with a fresh STK push.
// Every other status — the in-flight ones AND SUCCEEDED — must NOT spawn a
// second push: settlement (OPEN -> PAID) lands in a separate transaction after
// the callback marks the intent SUCCEEDED, so an intent can be SUCCEEDED while
// its invoice is still OPEN. Creating a new intent in that window double-charges.
const RETRYABLE_PRIOR_INTENT_STATUSES = new Set<string>([
	PaymentIntentStatus.FAILED,
	PaymentIntentStatus.CANCELED,
]);

const notFoundTokenResponse = {
	description: "No open invoice matches this payment token",
	headers: { ...commonHeaders },
	content: {
		"application/json": {
			schema: {
				type: "object",
				properties: {
					error: {
						type: "object",
						properties: {
							type: { type: "string", enum: ["invalid_request_error"] },
							code: {
								type: "string",
								enum: ["PAYMENT_LINK_NOT_FOUND", "PAYMENT_LINK_UNAVAILABLE"],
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
} as const;

/**
 * Resolve a token to an OPEN invoice or throw a customer-safe error. A missing
 * token is a 404; a non-OPEN invoice (already paid, void, uncollectible) is a
 * 410 Gone so the page can distinguish "wrong link" from "link expired".
 */
const requireOpenInvoiceByToken = async (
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

	if (invoice.status !== "OPEN") {
		throw new ApiError(
			"This payment link is no longer available.",
			"PAYMENT_LINK_UNAVAILABLE",
			410,
		);
	}

	return invoice;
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
											status: { type: "string", enum: ["OPEN"] },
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
						"410": notFoundTokenResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { token } = ctx.params;
			const invoice = await requireOpenInvoiceByToken(ctx, token);

			return ctx.json(
				{
					object: "payment_link" as const,
					invoice_number: invoice.number,
					amount_due: invoice.amount_due,
					currency: invoice.currency,
					status: "OPEN" as const,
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

			// Status polling must keep working after settlement, so unlike the
			// summary/pay routes this one does not require the invoice to be OPEN.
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
						"Initiate an M-PESA STK push for an open invoice by its public payment token. The supplied phone number is used only for this payment intent and is never saved to the customer profile.",
					parameters: [
						{
							name: "token",
							in: "path",
							required: true,
							schema: { type: "string" },
						},
					],
					requestBody: {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: {
										phone_number: {
											type: "string",
											description:
												"Kenyan M-PESA number in any common shape (07…, 01…, 254…, +254…).",
										},
									},
									required: ["phone_number"],
								},
							},
						},
					},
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
											invoice_status: { type: "string", enum: ["OPEN"] },
										},
										required: ["object", "status", "invoice_status"],
									},
								},
							},
						},
						"400": {
							description: "Invalid phone number or invoice not payable",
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
													code: { type: "string" },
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
						"404": notFoundTokenResponse,
						"410": notFoundTokenResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { token } = ctx.params;
			const rawPhoneNumber =
				typeof ctx.body?.phone_number === "string" ? ctx.body.phone_number : "";

			if (!rawPhoneNumber.trim()) {
				throw new ApiError(
					"A phone number is required to initiate payment.",
					"PHONE_NUMBER_REQUIRED",
					400,
				);
			}

			// Validates + normalizes to 254XXXXXXXXX (reused from the Daraja client);
			// throws a 400-mapped ApiError for non-Kenyan/malformed input.
			const phoneNumber = normalizePhoneNumber(rawPhoneNumber);

			const invoice = await requireOpenInvoiceByToken(ctx, token);

			if (invoice.amount_due <= 0) {
				throw new ApiError(
					"This invoice has nothing due.",
					"INVOICE_NOT_PAYABLE",
					400,
				);
			}

			const pendingResponse = () =>
				ctx.json(
					{
						object: "payment_attempt" as const,
						status: "pending" as const,
						invoice_status: "OPEN" as const,
					},
					{ status: 202 },
				);

			const existingPaymentIntent = invoice.payment_intent_id
				? await ctx.context.internalAdapter.findPaymentIntentById(
						invoice.payment_intent_id,
					)
				: null;

			// Idempotency: an existing intent that is in flight OR already SUCCEEDED
			// (but not yet reflected as a PAID invoice — settlement lags the callback)
			// means we must not fire another STK push, or the customer pays twice.
			// Only a FAILED/CANCELED prior intent is safe to retry with a new push.
			// (The DB also guards concurrent creates via `payment_intent_open_invoice_idx`.)
			if (
				existingPaymentIntent &&
				!RETRYABLE_PRIOR_INTENT_STATUSES.has(existingPaymentIntent.status)
			) {
				return pendingResponse();
			}

			let createdPaymentIntent: Awaited<
				ReturnType<typeof ctx.context.internalAdapter.createPaymentIntent>
			>;

			try {
				const { result } = await atomicStateChange(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						execute: () =>
							ctx.context.internalAdapter.createPaymentIntent({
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
							}),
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
				// `payment_intent_open_invoice_idx` (one open intent per invoice): a
				// concurrent /pay already opened an intent — treat as pending.
				if (
					error instanceof Error &&
					error.message.includes("payment_intent_open_invoice_idx")
				) {
					return pendingResponse();
				}
				throw error;
			}

			// Link the intent to the invoice for callback settlement, then confirm.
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

			await initiateProviderPayment(
				requirePayQueues(ctx),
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
