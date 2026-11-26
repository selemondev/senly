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
	originForbiddenResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
	unsupportedMediaTypeResponse,
} from "@/core/api/utils/openapi-responses";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { now } from "@/core/context/clock";
import { violatesConstraint } from "@/core/idempotency";
import { requireInvoicePaymentAmount } from "@/core/invoices/partial-payments";
import {
	type CanceledInvoicePaymentIntent,
	cancelUnsentPaymentIntentInTransaction,
	runCanceledInvoicePaymentIntentEffects,
} from "@/core/invoices/void-invoice";
import { resolveConfirm } from "@/core/payments/attempts/resolve-confirm";
import { enqueueAttemptSendOrFail } from "@/core/payments/attempts/send-attempt";
import { consumeStkPromptAllowance } from "@/core/payments/stk-prompt-limit";
import type { InvoiceResponse } from "@/core/schemas";
import type { RateLimiters } from "@/core/types/redis";
import type { Metadata } from "@/core/utils/metadata";

import { createPaymentEndpoint } from "../..";
import {
	isPromptInFlight,
	OPEN_PAYMENT_INTENT_STATUSES,
	type PayRouteContext,
	paymentPhoneNumberRequestBody,
	paymentPromptLimitResponse,
	refusePromptOnOtherPhone,
	requirePaymentPhoneNumber,
	requirePayQueues,
} from "./link-payment";

const payLinkRequestBody = {
	content: {
		"application/json": {
			schema: {
				...paymentPhoneNumberRequestBody.content["application/json"].schema,
				properties: {
					...paymentPhoneNumberRequestBody.content["application/json"].schema
						.properties,
					amount: {
						type: "integer",
						minimum: 1,
						description:
							"Amount to pay in minor units, in whole shillings. Defaults to amount_due. A smaller amount pays part of the invoice.",
					},
				},
			},
		},
	},
};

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

const paymentAttemptInProgress = () =>
	new ApiError(
		"This invoice already has a payment attempt in progress.",
		"PAYMENT_INTENT_ALREADY_PROCESSING",
		409,
	);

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
						"403": originForbiddenResponse,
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
				public: true,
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
						"403": originForbiddenResponse,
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
				public: true,
				$Infer: {
					body: {} as { phone_number: string; amount?: number },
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
					requestBody: payLinkRequestBody,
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
							"Invalid phone number, the invoice has nothing due, the amount is not in whole shillings or is above the M-PESA limit, amount is not a positive integer (INVOICE_PAYMENT_AMOUNT_INVALID with reason not_positive_integer), or the payment method is inactive on this server",
							[
								"PHONE_NUMBER_REQUIRED",
								"INVALID_PHONE_NUMBER",
								"INVOICE_NOT_PAYABLE",
								"INVALID_AMOUNT",
								"INVOICE_PAYMENT_AMOUNT_INVALID",
								"PAYMENT_AMOUNT_EXCEEDS_LIMIT",
								"PAYMENT_METHOD_INACTIVE",
							],
							{ refusal: true },
						),
						"403": originForbiddenResponse,
						"404": notFoundTokenResponse,
						"409": payLinkErrorResponse(
							"A prompt is already waiting on another phone, or the invoice changed while the payment was starting",
							["PAYMENT_IN_PROGRESS", "PAYMENT_INTENT_ALREADY_PROCESSING"],
							{ refusal: true },
						),
						"410": unavailableTokenResponse,
						"415": unsupportedMediaTypeResponse,
						"422": payLinkErrorResponse(
							"The amount is above amount_due (exceeds_amount_due), not in whole shillings (not_whole_shillings), below the minimum (below_minimum), or less than amount_due on an invoice that takes only full payments (partial_payments_disallowed); error.context holds reason, amount, amount_due, minimum and partial_payments",
							["INVOICE_PAYMENT_AMOUNT_INVALID"],
							{ refusal: true },
						),
						"429": paymentPromptLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const phoneNumber = requirePaymentPhoneNumber(ctx.body);
			const invoice = await requirePayableInvoiceByToken(ctx, ctx.params.token);
			return ctx.json(
				await startInvoiceTokenPayment(ctx, invoice, phoneNumber, {
					amount: ctx.body?.amount,
					scope: "pay.token.initiate",
				}),
				{ status: 202 },
			);
		},
	);

export const startInvoiceTokenPayment = async (
	ctx: PayRouteContext,
	invoice: InvoiceResponse,
	phoneNumber: string,
	options: {
		amount?: unknown;
		scope: string;
		audit?: { actor_id: string; metadata: Metadata };
	},
) => {
	if (invoice.amount_due <= 0) {
		throw payLinkRefusal("nothing_due", "INVOICE_NOT_PAYABLE", 400);
	}
	ctx.context.paymentRegistry.assertActive(
		"DARAJA",
		"buyer",
		invoice.test_clock_id,
	);

	const promptPending = {
		noun: "invoice",
		guidance: PAY_LINK_PROMPT_PENDING_GUIDANCE,
	};

	const pendingResponse = () => ({
		object: "payment_attempt" as const,
		status: "pending" as const,
		invoice_status: invoice.status,
	});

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
		await refusePromptOnOtherPhone(
			ctx.context.internalAdapter,
			existingPaymentIntent,
			phoneNumber,
			promptPending,
		);
		return pendingResponse();
	}

	const queues = requirePayQueues(ctx);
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

				const route = await resolveConfirm(ctx.context, {
					intent: {
						id: null,
						amount: chargeAmount,
						currency: current.currency,
						test_clock_id: current.test_clock_id,
					},
					paymentMethod: {
						provider: "DARAJA",
						phone: phoneNumber,
					},
				});
				const created = await internalAdapter.createPaymentIntent({
					amount: chargeAmount,
					currency: current.currency,
					phone_number: phoneNumber,
					customer_id: current.customer_id,
					provider: "DARAJA",
					description:
						current.description ?? `Payment for invoice ${current.number}`,
					invoice_id: current.id,
					subscription_id: current.subscription_id ?? undefined,
				});
				await internalAdapter.updateInvoice(current.id, {
					payment_intent_id: created.id,
				});
				const confirmed = await internalAdapter.confirmPaymentIntent(
					created.id,
				);
				if (!confirmed) throw paymentAttemptInProgress();

				return {
					kind: "created" as const,
					created,
					confirmed,
					superseded,
					previousPaymentIntentId: current.payment_intent_id,
					route,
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
		(error: unknown) => {
			if (violatesConstraint(error, "payment_intent_open_invoice_idx")) {
				return { kind: "conflict" as const };
			}
			throw error;
		},
	);

	if (attempt.kind === "conflict") {
		for (const intent of await internalAdapter.findPaymentIntentsByInvoice(
			invoice.id,
		)) {
			await refusePromptOnOtherPhone(
				internalAdapter,
				intent,
				phoneNumber,
				promptPending,
			);
		}
		return pendingResponse();
	}
	if (attempt.kind === "pending") {
		await refusePromptOnOtherPhone(
			internalAdapter,
			attempt.intent,
			phoneNumber,
			promptPending,
		);
		return pendingResponse();
	}
	const confirmedPaymentIntent = attempt.confirmed;

	await runCanceledInvoicePaymentIntentEffects(
		ctx.context,
		attempt.superseded,
		"payment_superseded",
	);

	await enqueueAttemptSendOrFail(
		ctx.context,
		queues,
		attempt.route,
		confirmedPaymentIntent,
		{
			beforeEnqueue: () =>
				consumeStkPromptAllowance(ctx.context, {
					paymentLinkId: invoice.id,
					phoneNumber,
					testClockId: invoice.test_clock_id,
				}),
		},
	);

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

	return pendingResponse();
};
