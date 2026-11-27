import type { z } from "zod";

import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import type { BetterCallOpenAPISchema } from "@/core/api/utils/openapi";
import { openapi } from "@/core/api/utils/openapi";
import {
	errorSchema,
	internalErrorResponse,
	originForbiddenResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
	unsupportedMediaTypeResponse,
} from "@/core/api/utils/openapi-responses";
import {
	deleteReportingValue,
	type ReportingResource,
	setReportingValue,
} from "@/core/reporting/reporting-values";
import {
	creditNoteRetrieveRequestSchema,
	invoiceRetrieveRequestSchema,
	paymentIntentRetrieveRequestSchema,
	payoutRetrieveRequestSchema,
	refundRetrieveRequestSchema,
	reportingValueSchema,
} from "@/core/schemas";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

export const reportingValueOpenApiSchema: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		currency: {
			type: "string",
			pattern: "^[A-Z]{3}$",
			description: "ISO 4217 currency code for the reporting value.",
		},
		amount: {
			type: "integer",
			description: "Reporting amount in minor units of the reporting currency.",
		},
		rate: {
			type: "string",
			description:
				"Positive decimal exchange rate string recorded by the caller.",
		},
		source: {
			type: "string",
			description: "Origin of the rate or reporting value.",
		},
		date: {
			type: "string",
			description: "ISO 8601 date or timestamp for the reporting value.",
		},
	},
	required: ["currency", "amount", "rate", "source", "date"],
};

const reportingDeleteOpenApiSchema: BetterCallOpenAPISchema = {
	type: "object",
	properties: {
		deleted: { type: "boolean" },
	},
	required: ["deleted"],
};

type ReportingEndpointSpec = {
	resource: ReportingResource;
	path: `/${string}/:id/reporting`;
	tag: string;
	label: string;
	setOperationId: string;
	deleteOperationId: string;
	notFoundCode: string;
	params: z.ZodObject<{ id: z.ZodString }>;
	hideFromReference?: boolean;
};

const createReportingEndpointPair = (spec: ReportingEndpointSpec) => {
	const setOpenApi = openapi({
		summary: `Set ${spec.label} reporting value`,
		tags: [spec.tag],
		description: `Set or replace the reporting value attached to a ${spec.label}. Reporting values are informational and never alter totals, balances, ledger entries or webhook amounts.`,
		requestBody: {
			content: {
				"application/json": {
					schema: reportingValueOpenApiSchema,
				},
			},
		},
		responses: {
			"200": {
				description: "Reporting value saved",
				headers: { ...commonHeaders },
				content: {
					"application/json": {
						schema: reportingValueOpenApiSchema,
					},
				},
			},
			"400": {
				description: "Invalid path parameter or request body",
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
			"404": {
				description: `${spec.label} not found`,
				headers: { ...commonHeaders },
				content: {
					"application/json": {
						schema: errorSchema("invalid_request_error", [spec.notFoundCode]),
					},
				},
			},
			"415": unsupportedMediaTypeResponse,
			"429": rateLimitResponse,
			"500": internalErrorResponse,
			"503": serviceUnavailableResponse,
		},
	});
	type ReportingEndpointMetadata = {
		openapi: typeof setOpenApi;
		hideFromReference?: boolean;
	};
	const setMetadata: ReportingEndpointMetadata = { openapi: setOpenApi };
	if (spec.hideFromReference) setMetadata.hideFromReference = true;

	const deleteOpenApi = openapi({
		summary: `Delete ${spec.label} reporting value`,
		tags: [spec.tag],
		description: `Clear the reporting value attached to a ${spec.label}.`,
		responses: {
			"200": {
				description: "Reporting value deleted",
				headers: { ...commonHeaders },
				content: {
					"application/json": {
						schema: reportingDeleteOpenApiSchema,
					},
				},
			},
			"400": {
				description: "Invalid path parameter",
				headers: { ...commonHeaders },
				content: {
					"application/json": {
						schema: errorSchema("invalid_request_error", ["VALIDATION_ERROR"], {
							includeParam: true,
						}),
					},
				},
			},
			"403": originForbiddenResponse,
			"404": {
				description: `${spec.label} not found`,
				headers: { ...commonHeaders },
				content: {
					"application/json": {
						schema: errorSchema("invalid_request_error", [spec.notFoundCode]),
					},
				},
			},
			"429": rateLimitResponse,
			"500": internalErrorResponse,
			"503": serviceUnavailableResponse,
		},
	});
	const deleteMetadata: ReportingEndpointMetadata = { openapi: deleteOpenApi };
	if (spec.hideFromReference) deleteMetadata.hideFromReference = true;

	return {
		set: (rateLimiter: RateLimiters) =>
			createPaymentEndpoint(
				spec.path,
				{
					method: "PUT",
					operationId: spec.setOperationId,
					use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
					params: spec.params,
					body: reportingValueSchema,
					metadata: setMetadata,
				},
				async (ctx) => {
					const value = await setReportingValue(
						{ adapter: ctx.context.adapter },
						spec.resource,
						ctx.params.id,
						ctx.body,
					);
					return ctx.json(value, { status: 200 });
				},
			),

		delete: (rateLimiter: RateLimiters) =>
			createPaymentEndpoint(
				spec.path,
				{
					method: "DELETE",
					operationId: spec.deleteOperationId,
					use: [versionMiddleware, requestIdMiddleware, rateLimiter.delete],
					params: spec.params,
					metadata: deleteMetadata,
				},
				async (ctx) => {
					const deleted = await deleteReportingValue(
						ctx.context.adapter,
						spec.resource,
						ctx.params.id,
					);
					return ctx.json({ deleted }, { status: 200 });
				},
			),
	};
};

const invoiceReporting = createReportingEndpointPair({
	resource: "invoice",
	path: "/invoices/:id/reporting",
	tag: "Invoices",
	label: "invoice",
	setOperationId: "setInvoiceReporting",
	deleteOperationId: "deleteInvoiceReporting",
	notFoundCode: "INVOICE_NOT_FOUND",
	params: invoiceRetrieveRequestSchema,
});

const creditNoteReporting = createReportingEndpointPair({
	resource: "credit_note",
	path: "/credit_notes/:id/reporting",
	tag: "Credit Notes",
	label: "credit note",
	setOperationId: "setCreditNoteReporting",
	deleteOperationId: "deleteCreditNoteReporting",
	notFoundCode: "CREDIT_NOTE_NOT_FOUND",
	params: creditNoteRetrieveRequestSchema,
});

const paymentIntentReporting = createReportingEndpointPair({
	resource: "payment_intent",
	path: "/payment_intents/:id/reporting",
	tag: "Payment Intents",
	label: "payment intent",
	setOperationId: "setPaymentIntentReporting",
	deleteOperationId: "deletePaymentIntentReporting",
	notFoundCode: "PAYMENT_INTENT_NOT_FOUND",
	params: paymentIntentRetrieveRequestSchema,
});

const refundReporting = createReportingEndpointPair({
	resource: "refund",
	path: "/refunds/:id/reporting",
	tag: "Refunds",
	label: "refund",
	setOperationId: "setRefundReporting",
	deleteOperationId: "deleteRefundReporting",
	notFoundCode: "REFUND_NOT_FOUND",
	params: refundRetrieveRequestSchema,
});

const payoutReporting = createReportingEndpointPair({
	resource: "payout",
	path: "/payouts/:id/reporting",
	tag: "Payouts",
	label: "payout",
	setOperationId: "setPayoutReporting",
	deleteOperationId: "deletePayoutReporting",
	notFoundCode: "PAYOUT_NOT_FOUND",
	params: payoutRetrieveRequestSchema,
	hideFromReference: true,
});

export const setInvoiceReporting = invoiceReporting.set;
export const deleteInvoiceReporting = invoiceReporting.delete;
export const setCreditNoteReporting = creditNoteReporting.set;
export const deleteCreditNoteReporting = creditNoteReporting.delete;
export const setPaymentIntentReporting = paymentIntentReporting.set;
export const deletePaymentIntentReporting = paymentIntentReporting.delete;
export const setRefundReporting = refundReporting.set;
export const deleteRefundReporting = refundReporting.delete;
export const setPayoutReporting = payoutReporting.set;
export const deletePayoutReporting = payoutReporting.delete;
