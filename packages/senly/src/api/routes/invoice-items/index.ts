import { isDeepStrictEqual } from "node:util";

import { ApiError } from "@senly/errors";
import { AuditAction, AuditActor, EventsEnum } from "@senly/shared";

import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getApiEventMeta } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { openapi } from "@/core/api/utils/openapi";
import {
	errorSchema,
	internalErrorResponse,
	originForbiddenResponse,
	rateLimitResponse,
	serviceUnavailableResponse,
	transactionalInternalErrorResponse,
	unsupportedMediaTypeResponse,
} from "@/core/api/utils/openapi-responses";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { stripPrefix } from "@/core/db/utils";
import { refuseUnsellablePrice } from "@/core/prices/availability";
import type {
	InvoiceItemCreateRequest,
	InvoiceItemListRequest,
	InvoiceItemsResponse,
	InvoiceItemUpdateRequest,
} from "@/core/schemas";
import {
	invoiceItemCreateSchema,
	invoiceItemDeleteSchema,
	invoiceItemListSchema,
	invoiceItemRetrieveSchema,
	invoiceItemUpdateSchema,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

const responses = (success: string, status = "200") => ({
	[status]: { description: success, headers: { ...commonHeaders } },
});
const mapInvoiceItemError = (cause: unknown): never => {
	if (cause instanceof ApiError) throw cause;
	if (cause instanceof Error && cause.message.includes("not found")) {
		throw new ApiError(cause.message, "INVOICE_ITEM_NOT_FOUND", 404);
	}
	throw cause;
};

const refuseUnsellableItemPrice = async (
	ctx: { context: PaymentContext },
	priceId: string,
) => {
	const price = await ctx.context.internalAdapter.findPriceById(priceId, {
		includeArchived: true,
	});
	if (price) {
		await refuseUnsellablePrice(ctx.context.internalAdapter, priceId, price);
	}
};

const TRACKED_ITEM_FIELDS = [
	"price_id",
	"discount_id",
	"description",
	"quantity",
	"unit_amount",
	"amount",
	"discount_amount",
	"tax_amount",
	"currency",
	"invoice_period_start",
	"invoice_period_end",
	"metadata",
] as const satisfies ReadonlyArray<keyof InvoiceItemsResponse>;

type TrackedItemAttributes = Partial<
	Pick<InvoiceItemsResponse, (typeof TRACKED_ITEM_FIELDS)[number]>
>;

const previousItemAttributes = (
	before: InvoiceItemsResponse,
	after: InvoiceItemsResponse,
) => {
	const previous: TrackedItemAttributes = {};
	for (const field of TRACKED_ITEM_FIELDS) {
		if (JSON.stringify(before[field]) !== JSON.stringify(after[field])) {
			Object.assign(previous, { [field]: before[field] });
		}
	}
	return previous;
};

class UnchangedInvoiceItem extends Error {
	constructor(readonly item: InvoiceItemsResponse) {
		super();
	}
}

const changesInvoiceItem = (
	item: InvoiceItemsResponse,
	data: InvoiceItemUpdateRequest,
) =>
	(data.price_id !== undefined &&
		(data.price_id ? stripPrefix(data.price_id).toLowerCase() : null) !==
			(item.price_id ? stripPrefix(item.price_id).toLowerCase() : null)) ||
	(data.description !== undefined && data.description !== item.description) ||
	(data.quantity !== undefined && data.quantity !== item.quantity) ||
	(data.unit_amount !== undefined && data.unit_amount !== item.unit_amount) ||
	(data.discount_id !== undefined &&
		(data.discount_id ? stripPrefix(data.discount_id).toLowerCase() : null) !==
			(item.discount_id
				? stripPrefix(item.discount_id).toLowerCase()
				: null)) ||
	(data.currency !== undefined && data.currency !== item.currency) ||
	(data.invoice_period_start !== undefined &&
		(data.invoice_period_start &&
			Math.floor(data.invoice_period_start.getTime() / 1000)) !==
			item.invoice_period_start) ||
	(data.invoice_period_end !== undefined &&
		(data.invoice_period_end &&
			Math.floor(data.invoice_period_end.getTime() / 1000)) !==
			item.invoice_period_end) ||
	(data.metadata !== undefined &&
		!isDeepStrictEqual(data.metadata, item.metadata));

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
					responses: {
						...responses("Invoice item created", "201"),
						"400": {
							description:
								"Invalid request body, the item would make the invoice total negative, or its price or product is inactive",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"INVOICE_TOTAL_NEGATIVE",
											"PRICE_NOT_ACTIVE",
											"PRODUCT_NOT_ACTIVE",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Invoice or price not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVOICE_NOT_FOUND",
										"PRICE_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description: "Conflicts with the current state",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVOICE_NOT_DRAFT",
									]),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"429": rateLimitResponse,
						"500": transactionalInternalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			try {
				const { invoice_id, price_id, ...rest } = ctx.body;
				if (price_id) await refuseUnsellableItemPrice(ctx, price_id);
				const { result, event } = await atomicStateChange(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						requireTransaction: true,
						execute: () =>
							ctx.context.internalAdapter.createInvoiceItem({
								...rest,
								invoice_id: stripPrefix(invoice_id),
								...(price_id ? { price_id: stripPrefix(price_id) } : {}),
							}),
						event: (item) => ({
							type: EventsEnum.INVOICE_ITEM_CREATED,
							data: { invoice_item: item },
							object_type: "invoice_item",
							object_id: item.id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.INVOICE_ITEM_CREATED,
								item.id,
							),
						}),
						afterEvent: async ({ result: item, event }) => {
							await ctx.context.internalAdapter.createAuditLog({
								action: AuditAction.CREATE,
								actor_type: AuditActor.API,
								object_type: "invoice_item",
								object_id: item.id,
								changes: { after: item },
								api_version: event.api_version,
								metadata: { request_id: ctx.context.requestId },
							});
						},
					},
				);

				await runPostCommitEffects(ctx, {
					event,
					scope: "invoice_item.create",
					task: async () => {
						emitEvent(ctx.context, {
							type: "invoice_item.created",
							data: buildEventData({
								domain: "invoice_item",
								action: "created",
								resource: result,
								apiEvent: getApiEventMeta(event),
							}),
						});
					},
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
					responses: {
						...responses("Invoice item retrieved"),
						"400": {
							description: "Invalid path parameter",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Invoice item not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVOICE_ITEM_NOT_FOUND",
									]),
								},
							},
						},
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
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
					responses: {
						...responses("Invoice item updated"),
						"400": {
							description:
								"Invalid request, the change would make the invoice total negative, or the new price or its product is inactive",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										[
											"VALIDATION_ERROR",
											"INVALID_JSON",
											"INVOICE_TOTAL_NEGATIVE",
											"PRICE_NOT_ACTIVE",
											"PRODUCT_NOT_ACTIVE",
										],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Invoice item, invoice or price not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVOICE_ITEM_NOT_FOUND",
										"INVOICE_NOT_FOUND",
										"PRICE_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"The invoice is not a draft, the request changes the period of an invoice item that bills meter usage, or a tax plugin is installed and the request sends price_id without quantity and unit_amount on a usage or tiered item",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVOICE_ITEM_AMOUNT_REQUIRED",
										"INVOICE_ITEM_USAGE_PERIOD_FIXED",
										"INVOICE_NOT_DRAFT",
									]),
								},
							},
						},
						"415": unsupportedMediaTypeResponse,
						"429": rateLimitResponse,
						"500": transactionalInternalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			try {
				const { id } = ctx.params;
				const { price_id, ...rest } = ctx.body;
				const { result, event } = await atomicStateChange(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						requireTransaction: true,
						execute: async () => {
							const before =
								await ctx.context.internalAdapter.lockInvoiceItem(id);
							if (!changesInvoiceItem(before, ctx.body)) {
								throw new UnchangedInvoiceItem(before);
							}
							if (
								price_id &&
								stripPrefix(price_id).toLowerCase() !==
									(before.price_id
										? stripPrefix(before.price_id).toLowerCase()
										: null)
							) {
								await refuseUnsellableItemPrice(ctx, price_id);
							}
							const item = await ctx.context.internalAdapter.updateInvoiceItem(
								id,
								{
									...rest,
									...(price_id !== undefined
										? { price_id: price_id ? stripPrefix(price_id) : null }
										: {}),
								},
							);
							return {
								item,
								previous_attributes: previousItemAttributes(before, item),
							};
						},
						event: ({ item, previous_attributes }) => ({
							type: EventsEnum.INVOICE_ITEM_UPDATED,
							data: { invoice_item: item, previous_attributes },
							object_type: "invoice_item",
							object_id: item.id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.INVOICE_ITEM_UPDATED,
								item.id,
							),
						}),
						afterEvent: async ({
							result: { item, previous_attributes },
							event,
						}) => {
							await ctx.context.internalAdapter.createAuditLog({
								action: AuditAction.UPDATE,
								actor_type: AuditActor.API,
								object_type: "invoice_item",
								object_id: item.id,
								changes: { before: previous_attributes, after: item },
								api_version: event.api_version,
								metadata: { request_id: ctx.context.requestId },
							});
						},
					},
				);

				await runPostCommitEffects(ctx, {
					event,
					scope: "invoice_item.update",
					task: async () => {
						emitEvent(ctx.context, {
							type: "invoice_item.updated",
							data: buildEventData({
								domain: "invoice_item",
								action: "updated",
								resource: result.item,
								apiEvent: getApiEventMeta(event),
								details: {
									previousAttributes: result.previous_attributes,
								},
							}),
						});
					},
				});

				return ctx.json(result.item, { status: 200 });
			} catch (error) {
				if (error instanceof UnchangedInvoiceItem) {
					return ctx.json(error.item, { status: 200 });
				}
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
					responses: {
						...responses("Invoice item deleted"),
						"400": {
							description:
								"Invalid path parameter, or the deletion would make the invoice total negative",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR", "INVOICE_TOTAL_NEGATIVE"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"404": {
							description: "Invoice item or invoice not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVOICE_ITEM_NOT_FOUND",
										"INVOICE_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description: "Conflicts with the current state",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVOICE_NOT_DRAFT",
									]),
								},
							},
						},
						"429": rateLimitResponse,
						"500": transactionalInternalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			try {
				const { id } = ctx.params;
				const { result, event } = await atomicStateChange(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						requireTransaction: true,
						execute: async () => {
							const existing =
								await ctx.context.internalAdapter.lockInvoiceItem(id);
							const deleted =
								await ctx.context.internalAdapter.deleteInvoiceItem(id);
							return { existing, deleted };
						},
						event: ({ deleted }) => ({
							type: EventsEnum.INVOICE_ITEM_DELETED,
							data: { invoice_item: deleted },
							object_type: "invoice_item",
							object_id: deleted.id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.INVOICE_ITEM_DELETED,
								deleted.id,
							),
						}),
						afterEvent: async ({ result: { existing, deleted }, event }) => {
							await ctx.context.internalAdapter.createAuditLog({
								action: AuditAction.DELETE,
								actor_type: AuditActor.API,
								object_type: "invoice_item",
								object_id: deleted.id,
								changes: { before: existing },
								api_version: event.api_version,
								metadata: { request_id: ctx.context.requestId },
							});
						},
					},
				);

				await runPostCommitEffects(ctx, {
					event,
					scope: "invoice_item.delete",
					task: async () => {
						emitEvent(ctx.context, {
							type: "invoice_item.deleted",
							data: buildEventData({
								domain: "invoice_item",
								action: "deleted",
								resource: result.deleted,
								apiEvent: getApiEventMeta(event),
								details: { previous: result.existing },
							}),
						});
					},
				});

				return ctx.json(result.deleted, { status: 200 });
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
					responses: {
						...responses("Invoice items retrieved"),
						"400": {
							description: "Invalid query parameter",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema(
										"invalid_request_error",
										["VALIDATION_ERROR", "INVALID_CURSOR"],
										{ includeParam: true },
									),
								},
							},
						},
						"403": originForbiddenResponse,
						"429": rateLimitResponse,
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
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
