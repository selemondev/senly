import { ApiError } from "@senly/errors";

import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { openapi } from "@/core/api/utils/openapi";
import {
	internalErrorResponse,
	originForbiddenResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
} from "@/core/api/utils/openapi-responses";
import { findCreditNote } from "@/core/credit-notes/credit-notes";
import { creditNotePdfByTokenRequestSchema } from "@/core/schemas";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";
import {
	documentErrorResponse,
	pdfOpenApiResponse,
	pdfResponse,
	renderCreditNoteFor,
} from "../invoices/documents";

export const retrieveCreditNotePdfByToken = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/pay/:token/credit_notes/:id/pdf",
		{
			method: "GET",
			operationId: "retrieveCreditNotePdfByToken",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: creditNotePdfByTokenRequestSchema,
			metadata: {
				public: true,
				$Infer: { body: {} },
				openapi: openapi({
					summary: "Download a credit note PDF",
					tags: ["Pay"],
					description:
						"Returns a credit note as an A4 PDF, found by the public payment token of the invoice it credits. The link in the credit note email points here. The PDF shows the customer's name and masked phone number.",
					parameters: [
						{
							name: "token",
							in: "path",
							required: true,
							schema: { type: "string" },
						},
					],
					responses: {
						"200": pdfOpenApiResponse("The credit note as a PDF"),
						"403": originForbiddenResponse,
						"404": documentErrorResponse(
							"No credit note of the invoice behind this payment token has this ID",
							"CREDIT_NOTE_NOT_FOUND",
						),
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const invoice =
				await ctx.context.internalAdapter.findInvoiceByPaymentToken(
					ctx.params.token,
				);
			const creditNote = invoice
				? await findCreditNote(ctx.context.adapter, ctx.params.id)
				: null;
			if (!invoice || !creditNote || creditNote.invoice_id !== invoice.id) {
				throw new ApiError(
					"No credit note matches this link.",
					"CREDIT_NOTE_NOT_FOUND",
					404,
				);
			}
			return pdfResponse(
				await renderCreditNoteFor(ctx.context, creditNote, "customer"),
				`${creditNote.number}.pdf`,
			);
		},
	);
