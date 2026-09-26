import { ApiError } from "@senly/errors";

import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { openapi } from "@/core/api/utils/openapi";
import {
	internalErrorResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
} from "@/core/api/utils/openapi-responses";
import { stripPrefix } from "@/core/db/utils";
import type {
	InvoiceItemCreateRequest,
	InvoiceItemListRequest,
	InvoiceItemUpdateRequest,
} from "@/core/schemas";
import {
	invoiceItemCreateSchema,
	invoiceItemDeleteSchema,
	invoiceItemListSchema,
	invoiceItemRetrieveSchema,
	invoiceItemUpdateSchema,
} from "@/core/schemas";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

const responses = (success: string, status = "200") => ({
	[status]: { description: success, headers: { ...commonHeaders } },
	"429": rateLimitResponse,
	"500": internalErrorResponse,
	"503": serviceUnavailableResponse,
});
const mapInvoiceItemError = (cause: unknown): never => {
	if (cause instanceof ApiError) throw cause;
	if (cause instanceof Error && cause.message.includes("not found")) {
		throw new ApiError(cause.message, "INVOICE_ITEM_NOT_FOUND", 404);
	}
	if (cause instanceof Error && cause.message.includes("not a draft")) {
		throw new ApiError(cause.message, "INVOICE_NOT_DRAFT", 409);
	}
	throw cause;
};

export const createInvoiceItem = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/invoice_line_items",
		{
			method: "POST",
			operationId: "createInvoiceItem",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.create],
			body: invoiceItemCreateSchema,
			metadata: {
				$Infer: { body: {} as InvoiceItemCreateRequest },
				openapi: openapi({
					summary: "Create an invoice item",
					tags: ["Invoice Items"],
					description: "Create an invoice item.",
					responses: responses("Invoice item created", "201"),
				}),
			},
		},
		async (ctx) => {
			try {
				const { invoice_id, price_id, ...rest } = ctx.body;
				const result = await ctx.context.internalAdapter.createInvoiceItem({
					...rest,
					invoice_id: stripPrefix(invoice_id),
					...(price_id ? { price_id: stripPrefix(price_id) } : {}),
				});
				return ctx.json(result, { status: 201 });
			} catch (error) {
				return mapInvoiceItemError(error);
			}
		},
	);

export const retrieveInvoiceItem = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/invoice_line_items/:id",
		{
			method: "GET",
			operationId: "retrieveInvoiceItem",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			params: invoiceItemRetrieveSchema,
			metadata: {
				openapi: openapi({
					summary: "Retrieve an invoice item",
					tags: ["Invoice Items"],
					description: "Retrieve an invoice item.",
					responses: responses("Invoice item retrieved"),
				}),
			},
		},
		async (ctx) => {
			const result = await ctx.context.internalAdapter.findInvoiceItemById(
				ctx.params.id,
			);
			if (!result) {
				throw new ApiError(
					`Invoice item ${ctx.params.id} not found`,
					"INVOICE_ITEM_NOT_FOUND",
					404,
				);
			}
			return ctx.json(result, { status: 200 });
		},
	);

export const updateInvoiceItem = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/invoice_line_items/:id",
		{
			method: "PUT",
			operationId: "updateInvoiceItem",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.update],
			params: invoiceItemRetrieveSchema,
			body: invoiceItemUpdateSchema,
			metadata: {
				$Infer: { body: {} as InvoiceItemUpdateRequest },
				openapi: openapi({
					summary: "Update an invoice item",
					tags: ["Invoice Items"],
					description: "Update a draft invoice item.",
					responses: responses("Invoice item updated"),
				}),
			},
		},
		async (ctx) => {
			try {
				const { price_id, ...rest } = ctx.body;
				const result = await ctx.context.internalAdapter.updateInvoiceItem(
					ctx.params.id,
					{
						...rest,
						...(price_id !== undefined
							? { price_id: price_id ? stripPrefix(price_id) : null }
							: {}),
					},
				);
				return ctx.json(result, { status: 200 });
			} catch (error) {
				return mapInvoiceItemError(error);
			}
		},
	);

export const deleteInvoiceItem = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/invoice_line_items/:id",
		{
			method: "DELETE",
			operationId: "deleteInvoiceItem",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.delete],
			params: invoiceItemDeleteSchema,
			metadata: {
				openapi: openapi({
					summary: "Delete an invoice item",
					tags: ["Invoice Items"],
					description: "Delete an invoice item.",
					responses: responses("Invoice item deleted"),
				}),
			},
		},
		async (ctx) => {
			try {
				return ctx.json(
					await ctx.context.internalAdapter.deleteInvoiceItem(ctx.params.id),
					{ status: 200 },
				);
			} catch (error) {
				return mapInvoiceItemError(error);
			}
		},
	);

export const listInvoiceItems = (rateLimiter: RateLimiters) =>
	createPaymentEndpoint(
		"/invoice_line_items",
		{
			method: "GET",
			operationId: "listInvoiceItems",
			use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
			query: invoiceItemListSchema,
			metadata: {
				$Infer: { query: {} as InvoiceItemListRequest },
				openapi: openapi({
					summary: "List invoice items",
					tags: ["Invoice Items"],
					description: "List invoice items.",
					responses: responses("Invoice items retrieved"),
				}),
			},
		},
		async (ctx) => {
			const { limit, starting_after, ending_before, invoice_id, price_id } =
				ctx.query;
			const result = await ctx.context.internalAdapter.listInvoiceItems(
				limit,
				starting_after,
				ending_before,
				{
					invoice_id: invoice_id ? stripPrefix(invoice_id) : undefined,
					price_id: price_id ? stripPrefix(price_id) : undefined,
				},
			);
			return ctx.json(result, { status: 200 });
		},
	);
