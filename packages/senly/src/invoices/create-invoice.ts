import { ApiError } from "@senly/errors";
import {
	AuditAction,
	type Currency,
	EventsEnum,
	Model,
	Price,
} from "@senly/shared";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { stripPrefix } from "@/core/db/utils";
import {
	type FinalizedDraftInvoice,
	finalizeDraftInvoiceInTransaction,
} from "@/core/invoices/finalize-invoice";
import { requireResendableInvoice } from "@/core/invoices/resend-email";
import type { VoidInvoiceWriter } from "@/core/invoices/void-invoice";
import type { AmountRules } from "@/core/payments/payment-method-router";
import { refuseUnsellablePrice } from "@/core/prices/availability";
import { findPriceAmountIn } from "@/core/prices/currency-options";
import type {
	EventResponse,
	InvoiceCreateRequest,
	InvoiceDraftCreateRequest,
	InvoiceItemsResponse,
	InvoiceLineCreateRequest,
	InvoiceResponse,
} from "@/core/schemas";
import { LINE_AMOUNT_LIMIT_MESSAGE } from "@/core/schemas/versions/2026-11-26/api/invoice-items.schema";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";

type InvoiceItemInput = Parameters<InternalAdapter["createInvoiceItem"]>[0];

export interface CreatedInvoiceItem {
	item: InvoiceItemsResponse;
	event: EventResponse;
}

export interface CreatedInvoice {
	invoice: InvoiceResponse;
	created: { invoice: InvoiceResponse; event: EventResponse };
	items: CreatedInvoiceItem[];
	finalized: FinalizedDraftInvoice | null;
}

export const createInvoiceInTransaction = async (
	internalAdapter: InternalAdapter,
	draft: InvoiceDraftCreateRequest & { currency: Currency },
	writer: VoidInvoiceWriter,
) => {
	const invoice = await internalAdapter.createInvoice(draft);
	const event = await internalAdapter.createEvent({
		type: EventsEnum.INVOICE_CREATED,
		data: { invoice },
		object_type: "invoice",
		object_id: invoice.id,
		api_version: writer.apiVersion,
		request_id: writer.requestId ?? undefined,
		idempotency_key: generateEventIdempotencyKey(
			EventsEnum.INVOICE_CREATED,
			invoice.id,
		),
	});
	await internalAdapter.createAuditLog({
		action: AuditAction.CREATE,
		object_type: "invoice",
		object_id: invoice.id,
		changes: { after: invoice },
		api_version: event.api_version,
		...writer.audit,
	});
	return { invoice, event };
};

const recordInvoiceItemCreated = async (
	internalAdapter: InternalAdapter,
	item: InvoiceItemsResponse,
	writer: VoidInvoiceWriter,
): Promise<CreatedInvoiceItem> => {
	const event = await internalAdapter.createEvent({
		type: EventsEnum.INVOICE_ITEM_CREATED,
		data: { invoice_item: item },
		object_type: "invoice_item",
		object_id: item.id,
		api_version: writer.apiVersion,
		request_id: writer.requestId ?? undefined,
		idempotency_key: generateEventIdempotencyKey(
			EventsEnum.INVOICE_ITEM_CREATED,
			item.id,
		),
	});
	await internalAdapter.createAuditLog({
		action: AuditAction.CREATE,
		object_type: "invoice_item",
		object_id: item.id,
		changes: { after: item },
		api_version: event.api_version,
		...writer.audit,
	});
	return { item, event };
};

export const createInvoiceItemInTransaction = async (
	internalAdapter: InternalAdapter,
	input: InvoiceItemInput,
	writer: VoidInvoiceWriter,
): Promise<CreatedInvoiceItem> =>
	recordInvoiceItemCreated(
		internalAdapter,
		await internalAdapter.createInvoiceItem(input),
		writer,
	);

const priceLineInput = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	invoice: InvoiceResponse,
	line: Extract<InvoiceLineCreateRequest, { price_id: string }>,
	index: number,
): Promise<InvoiceItemInput> => {
	const price = await internalAdapter.findPriceById(line.price_id, {
		includeArchived: true,
	});
	if (!price) {
		throw new ApiError(
			`No price found with id: '${line.price_id}'`,
			"PRICE_NOT_FOUND",
			404,
			{ param: "lines", index },
		);
	}
	await refuseUnsellablePrice(internalAdapter, line.price_id, price);
	if (
		price.type === Price.METERED ||
		(price.model !== Model.FLAT && price.model !== Model.PER_UNIT) ||
		price.transform_quantity.divide_by !== null
	) {
		throw new ApiError(
			`Price '${line.price_id}' has no fixed unit amount; send unit_amount and description on line ${index} instead`,
			"PRICE_NOT_QUOTABLE",
			400,
			{ param: "lines", index },
		);
	}
	const resolved = await findPriceAmountIn(adapter, price.id, invoice.currency);
	if (!resolved || resolved.kind !== "unit") {
		throw new ApiError(
			`Price '${line.price_id}' has no amount configured for currency ${invoice.currency}`,
			"CURRENCY_MISMATCH",
			400,
			{ param: "lines", index, currency: invoice.currency },
		);
	}
	if (!Number.isSafeInteger(line.quantity * resolved.unit_amount)) {
		throw new ApiError(LINE_AMOUNT_LIMIT_MESSAGE, "VALIDATION_ERROR", 400, {
			param: "lines",
			index,
		});
	}
	const description =
		line.description ??
		(await internalAdapter.findProductById(price.product_id))?.name ??
		price.id;
	return {
		invoice_id: stripPrefix(invoice.id),
		price_id: stripPrefix(price.id),
		description,
		quantity: line.quantity,
		unit_amount: resolved.unit_amount,
		currency: line.currency ?? invoice.currency,
		discount_id: line.discount_id,
		metadata: line.metadata,
	};
};

export const createInvoiceWithLinesInTransaction = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	request: InvoiceCreateRequest & { currency: Currency },
	writer: VoidInvoiceWriter,
	amountRules: (currency: string) => AmountRules,
): Promise<CreatedInvoice> => {
	const { lines = [], finalize = false, send = false, ...draft } = request;
	const oneCall = lines.length > 0 || finalize;
	if (oneCall) {
		if (draft.subscription_id) {
			await internalAdapter.lockSubscription(
				stripPrefix(draft.subscription_id),
			);
		}
		await internalAdapter.lockCustomer(stripPrefix(draft.customer_id));
	}
	const created = await createInvoiceInTransaction(
		internalAdapter,
		draft,
		writer,
	);
	const invoiceId = stripPrefix(created.invoice.id);
	if (!oneCall) {
		return {
			invoice: created.invoice,
			created,
			items: [],
			finalized: null,
		};
	}

	const inputs: Omit<InvoiceItemInput, "invoice_id">[] = [];
	for (const [index, line] of lines.entries()) {
		inputs.push(
			"price_id" in line
				? await priceLineInput(
						internalAdapter,
						adapter,
						created.invoice,
						line,
						index,
					)
				: {
						description: line.description,
						quantity: line.quantity,
						unit_amount: line.unit_amount,
						currency: line.currency ?? created.invoice.currency,
						discount_id: line.discount_id,
						metadata: line.metadata,
					},
		);
	}
	const items: CreatedInvoiceItem[] = [];
	for (const item of await internalAdapter.createInvoiceItems(
		invoiceId,
		inputs,
	)) {
		items.push(await recordInvoiceItemCreated(internalAdapter, item, writer));
	}

	const finalized = finalize
		? await finalizeDraftInvoiceInTransaction(
				internalAdapter,
				invoiceId,
				{},
				writer,
				amountRules,
			)
		: null;
	if (send && finalized) requireResendableInvoice(finalized.invoice);

	const invoice =
		finalized?.invoice ?? (await internalAdapter.findInvoiceById(invoiceId));
	if (!invoice) {
		throw new Error(
			`Invoice ${created.invoice.id} vanished in its own transaction`,
		);
	}
	return { invoice, created, items, finalized };
};
