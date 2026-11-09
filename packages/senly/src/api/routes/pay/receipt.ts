import { ApiError } from "@senly/errors";
import { InvoiceStatus } from "@senly/shared";

import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { openapi } from "@/core/api/utils/openapi";
import {
	internalErrorResponse,
	originForbiddenResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
} from "@/core/api/utils/openapi-responses";
import type { RateLimiters } from "@/core/types/redis";

import { payLinkErrorResponse, payLinkRefusal, unavailableReason } from ".";
import { createPaymentEndpoint } from "../..";
import {
	documentErrorResponse,
	pdfOpenApiResponse,
	pdfResponse,
	renderDocumentFor,
} from "../invoices/documents";

export const retrieveReceiptPdfByToken = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/pay/:token/receipt.pdf",
		{
			method: "GET",
			operationId: "retrieveReceiptPdfByToken",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			metadata: {
				public: true,
				$Infer: { body: {} },
				openapi: openapi({
					summary: "Download a payment receipt PDF",
					tags: ["Pay"],
					description:
						"Returns the receipt of a paid invoice as an A4 PDF, found by its public payment token. The receipt shows the customer's name and masked phone number and lists the M-PESA receipt number of each payment.",
					parameters: [
						{
							name: "token",
							in: "path",
							required: true,
							schema: { type: "string" },
						},
					],
					responses: {
						"200": pdfOpenApiResponse("The receipt as a PDF"),
						"403": originForbiddenResponse,
						"404": documentErrorResponse(
							"No invoice matches this payment token",
							"PAYMENT_LINK_NOT_FOUND",
						),
						"409": documentErrorResponse(
							"The invoice is open or uncollectible and not paid yet",
							"RECEIPT_NOT_AVAILABLE",
						),
						"410": payLinkErrorResponse(
							"The invoice is void or not finalized; context.reason names which",
							["PAYMENT_LINK_UNAVAILABLE"],
							{ refusal: true },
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
			if (!invoice) {
				throw new ApiError(
					"This payment link is invalid.",
					"PAYMENT_LINK_NOT_FOUND",
					404,
				);
			}
			if (
				invoice.status === InvoiceStatus.OPEN ||
				invoice.status === InvoiceStatus.UNCOLLECTIBLE
			) {
				throw new ApiError(
					"This invoice is not paid yet and has no receipt.",
					"RECEIPT_NOT_AVAILABLE",
					409,
					{ status: invoice.status },
				);
			}
			if (invoice.status !== InvoiceStatus.PAID || invoice.number === null) {
				throw payLinkRefusal(
					unavailableReason(invoice.status),
					"PAYMENT_LINK_UNAVAILABLE",
					410,
				);
			}
			return pdfResponse(
				await renderDocumentFor(ctx.context, invoice, "receipt"),
				`${invoice.number}-receipt.pdf`,
			);
		},
	);
