import { ApiError } from "@senly/errors";

import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { openapi, type SenlyOpenAPIResponse } from "@/core/api/utils/openapi";
import {
	errorSchema,
	internalErrorResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
} from "@/core/api/utils/openapi-responses";
import { renderCreditNoteDocument } from "@/core/documents/credit-note-document";
import {
	type InvoiceDocumentKind,
	renderInvoiceDocument,
} from "@/core/documents/invoice-document";
import { paymentLines } from "@/core/payments/payment-line";
import type { CreditNoteResponse, InvoiceResponse } from "@/core/schemas";
import { invoiceRetrieveRequestSchema } from "@/core/schemas";
import { resolveBillingTimeZone } from "@/core/subscriptions/zoned-time";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

export const pdfResponse = (
	pdf: Uint8Array<ArrayBuffer>,
	filename: string,
): Response =>
	new Response(pdf, {
		status: 200,
		headers: {
			"Content-Type": "application/pdf",
			"Content-Disposition": `inline; filename="${filename}"`,
			"Cache-Control": "private, no-store",
		},
	});

export const pdfOpenApiResponse = (
	description: string,
): SenlyOpenAPIResponse => ({
	description,
	headers: { ...commonHeaders },
	content: {
		"application/pdf": { schema: { type: "string", format: "binary" } },
	},
});

export const documentErrorResponse = (
	description: string,
	code: string,
): SenlyOpenAPIResponse => ({
	description,
	headers: { ...commonHeaders },
	content: {
		"application/json": {
			schema: errorSchema("invalid_request_error", [code]),
		},
	},
});

export type DocumentContext = Pick<
	PaymentContext,
	"appName" | "networkDirectory"
> & {
	options: Pick<SenlyOptions, "invoices" | "billingTimeZone">;
	internalAdapter: Pick<
		InternalAdapter,
		| "findCustomerById"
		| "findSubscriptionById"
		| "findPaymentIntentsByInvoice"
		| "findLatestPaymentAttempts"
	>;
};

const documentTimeZoneFor = async (
	context: DocumentContext,
	invoice: InvoiceResponse,
): Promise<string> => {
	const subscription = invoice.subscription_id
		? await context.internalAdapter.findSubscriptionById(
				invoice.subscription_id,
			)
		: null;
	if (subscription) return subscription.billing_time_zone;
	const customer = await context.internalAdapter.findCustomerById(
		invoice.customer_id,
	);
	return resolveBillingTimeZone({
		customerTimeZone: customer?.time_zone,
		defaultTimeZone: context.options.billingTimeZone,
	});
};

export const renderDocumentFor = async (
	context: DocumentContext,
	invoice: InvoiceResponse,
	kind: InvoiceDocumentKind,
): Promise<Uint8Array<ArrayBuffer>> =>
	renderInvoiceDocument({
		kind,
		seller: context.options.invoices?.seller ?? { name: context.appName },
		invoice,
		payments: await paymentLines(context, invoice),
		timeZone: await documentTimeZoneFor(context, invoice),
	});

export const renderCreditNoteFor = async (
	context: PaymentContext,
	creditNote: CreditNoteResponse,
	audience: "merchant" | "customer",
): Promise<Uint8Array<ArrayBuffer>> => {
	const invoice = await context.internalAdapter.findInvoiceById(
		creditNote.invoice_id,
	);
	if (!invoice) {
		throw new ApiError(
			`No invoice found with id: '${creditNote.invoice_id}'`,
			"INVOICE_NOT_FOUND",
			404,
		);
	}
	return renderCreditNoteDocument({
		audience,
		seller: context.options.invoices?.seller ?? { name: context.appName },
		creditNote,
		invoice,
		timeZone: await documentTimeZoneFor(context, invoice),
	});
};

export const retrieveInvoicePdf = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/invoices/:id/pdf",
		{
			method: "GET",
			operationId: "retrieveInvoicePdf",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: invoiceRetrieveRequestSchema,
			metadata: {
				$Infer: { body: {} },
				openapi: openapi({
					summary: "Download an invoice PDF",
					tags: ["Invoices"],
					description:
						"Returns a finalized invoice as an A4 PDF with the seller details from `invoices.seller`, the customer, the line items, tax, the customer balance applied, totals and the M-PESA receipt number of each payment.",
					responses: {
						"200": pdfOpenApiResponse("The invoice as a PDF"),
						"404": documentErrorResponse(
							"No invoice has this ID",
							"INVOICE_NOT_FOUND",
						),
						"409": documentErrorResponse(
							"The invoice is a draft; finalize it first",
							"INVOICE_NOT_FINALIZED",
						),
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const { id } = ctx.params;
			const invoice = await ctx.context.internalAdapter.findInvoiceById(id);
			if (!invoice) {
				throw new ApiError(
					`No invoice found with id: '${id}'`,
					"INVOICE_NOT_FOUND",
					404,
				);
			}
			if (invoice.finalized_at === null || invoice.number === null) {
				throw new ApiError(
					`Invoice '${id}' is a draft and has no PDF.`,
					"INVOICE_NOT_FINALIZED",
					409,
					{ status: invoice.status },
				);
			}
			return pdfResponse(
				await renderDocumentFor(ctx.context, invoice, "invoice"),
				`${invoice.number}.pdf`,
			);
		},
	);
