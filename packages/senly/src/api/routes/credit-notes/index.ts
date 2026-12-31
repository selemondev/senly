import { ApiError, IdempotencyKeyRequiredError } from "@senly/errors";
import {
	AuditActor,
	CreditNoteOutcome,
	CreditNoteReason,
	CreditNoteStatus,
} from "@senly/shared";

import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData } from "@/core/api/utils/event-schema";
import {
	type BetterCallOpenAPISchema,
	idempotencyKeyParameter,
	openapi,
} from "@/core/api/utils/openapi";
import {
	errorResponseOpenApi,
	transactionalInternalErrorResponse,
} from "@/core/api/utils/openapi-responses";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { getDurationMs } from "@/core/api/utils/request-timing";
import { runWithTransaction } from "@/core/context";
import { realClock, runWithClock } from "@/core/context/clock";
import {
	type CreditNoteChange,
	type CreditNoteWriter,
	createCreditNote as createCreditNoteRecord,
	findCreditNote,
	listCreditNotes as readCreditNotes,
	voidCreditNote as voidCreditNoteRecord,
} from "@/core/credit-notes/credit-notes";
import { enqueueCreditNoteEmail } from "@/core/credit-notes/email";
import {
	claimIdempotencyRecord,
	completeIdempotencyRecord,
	idempotencyRequestHashes,
	readIdempotencyKey,
	settleIdempotencyFailure,
	violatesConstraint,
} from "@/core/idempotency";
import { prepareConfiguredRefund } from "@/core/payments/configured-refund";
import type {
	CreditNoteCreateRequest,
	CreditNoteListRequest,
} from "@/core/schemas";
import {
	creditNoteCreateRequestSchema,
	creditNoteListRequestSchema,
	creditNoteRetrieveRequestSchema,
	publishedCurrencySchema,
} from "@/core/schemas";
import { runSubscriptionRestoredEffects } from "@/core/subscriptions/dunning";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { getAuditIpAddress } from "@/core/utils/request-ip";

import { createPaymentEndpoint } from "../..";
import {
	pdfOpenApiResponse,
	pdfResponse,
	renderCreditNoteFor,
} from "../invoices/documents";

type CreditNoteRouteContext = {
	context: PaymentContext & { requestId?: string };
	request?: Request;
};

const requestMeta = (
	ctx: CreditNoteRouteContext,
	route: string,
	startedAt: number,
	statusCode: number,
) => ({
	requestId: ctx.context.requestId ?? null,
	method: ctx.request?.method ?? null,
	route,
	statusCode,
	durationMs: getDurationMs(startedAt),
	userAgent: ctx.request?.headers.get("user-agent") ?? null,
	forwardedFor: ctx.request?.headers.get("x-forwarded-for") ?? null,
	realIp: ctx.request?.headers.get("x-real-ip") ?? null,
});

const writerFor = (ctx: CreditNoteRouteContext): CreditNoteWriter => {
	const audit: CreditNoteWriter["audit"] = {
		actor_type: AuditActor.API,
		ip_address: getAuditIpAddress(ctx.request, ctx.context.options),
		user_agent: ctx.request?.headers.get("user-agent") ?? undefined,
	};
	if (ctx.context.requestId) {
		audit.metadata = { request_id: ctx.context.requestId };
	}
	return {
		apiVersion: ctx.context.version,
		requestId: ctx.context.requestId,
		paymentRegistry: ctx.context.paymentRegistry,
		prepareRefund: (input) => prepareConfiguredRefund(ctx.context, input),
		audit,
	};
};

const deliverChange = async (
	ctx: CreditNoteRouteContext,
	change: CreditNoteChange,
	action: "created" | "voided",
	route: string,
	startedAt: number,
	statusCode: number,
) => {
	for (const event of change.events) {
		await runPostCommitEffects(ctx, { event, scope: event.type });
	}
	await runSubscriptionRestoredEffects(ctx.context, change.restored);
	if (action === "created") {
		await enqueueCreditNoteEmail(
			ctx.context,
			change.creditNote,
			change.invoice,
		).catch((error) => {
			ctx.context.logger.warn("Could not queue the credit note email", {
				invoice: { invoiceId: change.invoice.id },
				error,
			});
		});
	}
	emitEvent(ctx.context, {
		type: `credit_note.${action}`,
		data: buildEventData({
			domain: "credit_note",
			action,
			resource: change.creditNote,
			request: requestMeta(ctx, route, startedAt, statusCode),
			related: { invoiceId: change.invoice.id },
		}),
	});
};

const creditNoteOpenApiSchema: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		id: { type: "string", example: "cn_0199a4d6-8f43-7b52-9b0f-3a1c2e4d5f60" },
		object: { type: "string", enum: ["credit_note"] },
		number: { type: "string", example: "CN-000001" },
		invoice_id: { type: "string" },
		customer_id: { type: "string" },
		status: { type: "string", enum: Object.values(CreditNoteStatus) },
		outcome: { type: "string", enum: Object.values(CreditNoteOutcome) },
		reason: { type: "string", enum: Object.values(CreditNoteReason) },
		amount: {
			type: "integer",
			description:
				"Credited amount in minor units of the invoice currency, including VAT",
		},
		tax: {
			type: "integer",
			description:
				"VAT included in the credit, in minor units of the invoice currency",
		},
		currency: { type: "string", enum: publishedCurrencySchema.options },
		lines: {
			type: "array",
			items: {
				type: "object",
				properties: {
					invoice_item_id: { type: "string" },
					description: { type: "string" },
					amount: { type: "integer" },
					tax: { type: "integer" },
				},
			},
		},
		refund_id: { type: "string", nullable: true },
		memo: { type: "string", nullable: true },
		reporting: { $ref: "#/components/schemas/ReportingValue", nullable: true },
		metadata: { type: "object" },
		voided_at: { type: "integer", nullable: true },
		created_at: { type: "integer" },
		updated_at: { type: "integer", nullable: true },
	},
};

export const createCreditNote = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/credit_notes",
		{
			method: "POST",
			operationId: "createCreditNote",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: creditNoteCreateRequestSchema,
			metadata: {
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { body: {} as CreditNoteCreateRequest },
				openapi: openapi({
					summary: "Create a credit note",
					tags: ["Credit Notes"],
					description:
						"Issues a numbered credit note against an OPEN or PAID invoice, by amount or by invoice item. " +
						"On an OPEN invoice the outcome REDUCE_AMOUNT_DUE lowers amount_due. " +
						"On a PAID invoice the outcome REFUND creates a PENDING refund of the original payment, and CUSTOMER_BALANCE adds the amount to the customer balance. " +
						"Requires an Idempotency-Key header.",
					parameters: [idempotencyKeyParameter(true)],
					requestBodyExample: {
						invoice_id: "in_0199a4d6-8f43-7b52-9b0f-3a1c2e4d5f60",
						amount: 58000,
						outcome: "CUSTOMER_BALANCE",
						reason: "PRODUCT_UNSATISFACTORY",
					},
					responses: {
						"201": {
							description: "Credit note created",
							headers: { ...commonHeaders },
							content: {
								"application/json": { schema: creditNoteOpenApiSchema },
							},
						},
						"400": errorResponseOpenApi(
							400,
							"Invalid request or Idempotency-Key, or the remaining amount due or refund amount cannot be collected in this currency",
							[
								"IDEMPOTENCY_KEY_REQUIRED",
								"IDEMPOTENCY_KEY_TOO_LONG",
								"INVALID_AMOUNT",
								"REFUND_AMOUNT_OFF_STEP",
							],
						),
						"404": errorResponseOpenApi(404, "Invoice not found", [
							"INVOICE_NOT_FOUND",
						]),
						"409": errorResponseOpenApi(
							409,
							"The invoice status, payment or remaining amount does not allow this credit note",
							[
								"CREDIT_NOTE_INVOICE_NOT_CREDITABLE",
								"CREDIT_NOTE_OUTCOME_NOT_ALLOWED",
								"CREDIT_NOTE_AMOUNT_EXCEEDS_INVOICE",
								"CREDIT_NOTE_LINE_NOT_FOUND",
								"CREDIT_NOTE_REFUND_UNAVAILABLE",
								"REFUND_ALREADY_IN_FLIGHT",
								"INVOICE_PAYMENT_IN_PROGRESS",
								"IDEMPOTENCY_IN_PROGRESS",
							],
						),
						"500": transactionalInternalErrorResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const body = ctx.body;
			const scope = `credit_note.create:${body.invoice_id}`;
			const idempotencyKey = readIdempotencyKey(ctx);
			if (!idempotencyKey) throw new IdempotencyKeyRequiredError(scope);

			const invoice = await ctx.context.internalAdapter.findInvoiceById(
				body.invoice_id,
			);
			if (!invoice) {
				throw new ApiError(
					`No invoice found with id: '${body.invoice_id}'`,
					"INVOICE_NOT_FOUND",
					404,
				);
			}
			const idempotency = await claimIdempotencyRecord(ctx.context, {
				scope,
				key: idempotencyKey,
				...idempotencyRequestHashes(body),
			});
			if (idempotency.kind === "replay") {
				// SAFETY: idempotency records for credit_note.create store serialized CreditNoteChange["creditNote"] payloads.
				return ctx.json(
					idempotency.response as CreditNoteChange["creditNote"],
					{
						status: idempotency.responseStatus ?? 201,
					},
				);
			}
			let claim: { recordId: string; lockToken: number } | null = {
				recordId: idempotency.recordId,
				lockToken: idempotency.lockToken,
			};

			try {
				return await runWithClock(
					await resolveRowClock(
						ctx.context.internalAdapter,
						invoice.test_clock_id ?? null,
					),
					async () => {
						const acquired = claim!;
						const change = await runWithTransaction(
							ctx.context.adapter,
							async () => {
								const created = await createCreditNoteRecord(
									ctx.context.internalAdapter,
									ctx.context.adapter,
									body,
									writerFor(ctx),
								);
								await completeIdempotencyRecord(ctx.context, {
									recordId: acquired.recordId,
									lockToken: acquired.lockToken,
									responseBody: created.creditNote,
									responseStatus: 201,
								});
								return created;
							},
							{ requireTransaction: true },
						);
						claim = null;
						await deliverChange(
							ctx,
							change,
							"created",
							"/credit_notes",
							startedAt,
							201,
						);
						return ctx.json(change.creditNote, { status: 201 });
					},
				);
			} catch (error) {
				const refusal = violatesConstraint(error, "refunds_in_flight_idx")
					? new ApiError(
							`A refund is already in flight for the payment of invoice ${body.invoice_id}`,
							"REFUND_ALREADY_IN_FLIGHT",
							409,
						)
					: error;
				if (claim) {
					throw await settleIdempotencyFailure(ctx.context, {
						recordId: claim.recordId,
						lockToken: claim.lockToken,
						error: refusal,
						requestId: ctx.context.requestId,
					});
				}
				throw refusal;
			}
		},
	);

export const voidCreditNote = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/credit_notes/:id/void",
		{
			method: "POST",
			operationId: "voidCreditNote",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: creditNoteRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Void a credit note",
					tags: ["Credit Notes"],
					description:
						"Voids a REDUCE_AMOUNT_DUE credit note while its invoice is OPEN, or a CUSTOMER_BALANCE credit note while the customer balance still holds its amount. " +
						"REFUND credit notes cannot be voided.",
					responses: {
						"200": {
							description: "Credit note voided",
							headers: { ...commonHeaders },
							content: {
								"application/json": { schema: creditNoteOpenApiSchema },
							},
						},
						"400": errorResponseOpenApi(
							400,
							"The restored amount due cannot be collected in this currency",
							["INVALID_AMOUNT"],
						),
						"404": errorResponseOpenApi(404, "Credit note not found", [
							"CREDIT_NOTE_NOT_FOUND",
						]),
						"409": errorResponseOpenApi(
							409,
							"The credit note cannot be voided",
							["CREDIT_NOTE_NOT_VOIDABLE", "INVOICE_PAYMENT_IN_PROGRESS"],
						),
						"500": transactionalInternalErrorResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const { id } = ctx.params;
			const existing = await findCreditNote(ctx.context.adapter, id);
			if (!existing) {
				throw new ApiError(
					`No credit note found with id: '${id}'`,
					"CREDIT_NOTE_NOT_FOUND",
					404,
				);
			}
			const invoice = await ctx.context.internalAdapter.findInvoiceById(
				existing.invoice_id,
			);
			return runWithClock(
				await resolveRowClock(
					ctx.context.internalAdapter,
					invoice?.test_clock_id ?? null,
				),
				async () => {
					const change = await voidCreditNoteRecord(
						ctx.context.internalAdapter,
						ctx.context.adapter,
						id,
						writerFor(ctx),
					);
					await deliverChange(
						ctx,
						change,
						"voided",
						"/credit_notes/:id/void",
						startedAt,
						200,
					);
					return ctx.json(change.creditNote, { status: 200 });
				},
			);
		},
	);

export const retrieveCreditNote = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/credit_notes/:id",
		{
			method: "GET",
			operationId: "retrieveCreditNote",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: creditNoteRetrieveRequestSchema,
			metadata: {
				openapi: openapi({
					summary: "Retrieve a credit note",
					tags: ["Credit Notes"],
					description: "Retrieves a credit note by its ID.",
					responses: {
						"200": {
							description: "Credit note retrieved",
							headers: { ...commonHeaders },
							content: {
								"application/json": { schema: creditNoteOpenApiSchema },
							},
						},
						"404": errorResponseOpenApi(404, "Credit note not found", [
							"CREDIT_NOTE_NOT_FOUND",
						]),
					},
				}),
			},
		},
		async (ctx) => {
			const creditNote = await findCreditNote(
				ctx.context.adapter,
				ctx.params.id,
			);
			if (!creditNote) {
				throw new ApiError(
					`No credit note found with id: '${ctx.params.id}'`,
					"CREDIT_NOTE_NOT_FOUND",
					404,
				);
			}
			return ctx.json(creditNote, { status: 200 });
		},
	);

export const listCreditNotes = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/credit_notes",
		{
			method: "GET",
			operationId: "listCreditNotes",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: creditNoteListRequestSchema,
			metadata: {
				// SAFETY: $Infer is a compile-time phantom type marker read by better-call.
				$Infer: { query: {} as CreditNoteListRequest },
				openapi: openapi({
					summary: "List credit notes",
					tags: ["Credit Notes"],
					description:
						"Lists credit notes, filtered by invoice or customer, newest first.",
					responses: {
						"200": {
							description: "Credit notes retrieved",
							headers: { ...commonHeaders },
						},
					},
				}),
			},
		},
		async (ctx) => {
			const { invoice_id, customer_id, limit, starting_after, ending_before } =
				ctx.query;
			return ctx.json(
				await readCreditNotes(ctx.context.adapter, {
					invoiceId: invoice_id,
					customerId: customer_id,
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
				}),
				{ status: 200 },
			);
		},
	);

export const retrieveCreditNotePdf = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/credit_notes/:id/pdf",
		{
			method: "GET",
			operationId: "retrieveCreditNotePdf",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: creditNoteRetrieveRequestSchema,
			metadata: {
				$Infer: { body: {} },
				openapi: openapi({
					summary: "Download a credit note PDF",
					tags: ["Credit Notes"],
					description:
						"Returns a credit note as an A4 PDF named after its number, with the seller details from `invoices.seller`, the customer, the credited lines, VAT and the outcome.",
					responses: {
						"200": pdfOpenApiResponse("The credit note as a PDF"),
						"404": errorResponseOpenApi(404, "No credit note has this ID", [
							"CREDIT_NOTE_NOT_FOUND",
						]),
					},
				}),
			},
		},
		async (ctx) => {
			const { id } = ctx.params;
			const creditNote = await findCreditNote(ctx.context.adapter, id);
			if (!creditNote) {
				throw new ApiError(
					`No credit note found with id: '${id}'`,
					"CREDIT_NOTE_NOT_FOUND",
					404,
				);
			}
			return pdfResponse(
				await renderCreditNoteFor(ctx.context, creditNote, "merchant"),
				`${creditNote.number}.pdf`,
			);
		},
	);
