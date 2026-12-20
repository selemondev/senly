import { ApiError } from "@senly/errors";
import {
	type Currency,
	InvoiceBillingReason,
	TaxBehavior,
} from "@senly/shared";

import { runWithTransaction } from "@/core/context";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import {
	editedLineMetadata,
	storedLineMetadata,
} from "@/core/db/adapters/internal/billing-thresholds";
import { bodyValidationError } from "@/core/db/adapters/internal/invoice-pricing";
import {
	findAllInvoiceLines,
	isStorableLineItemId,
	lineItemResponse,
} from "@/core/db/adapters/internal/responses/billing";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { findPriceAmountIn } from "@/core/prices/currency-options";
import type {
	InvoiceItemCreateRequest,
	InvoiceItemsResponse,
	InvoiceItemUpdateRequest,
} from "@/core/schemas";
import { LINE_AMOUNT_LIMIT_MESSAGE } from "@/core/schemas/versions/2026-11-26/api/invoice-items.schema";
import type { InternalAdapter } from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import type { DbInvoice } from "@/core/types/db/schema/db";

type NewInvoiceItem = Omit<InvoiceItemCreateRequest, "currency"> & {
	currency: Currency;
};

type InvoiceItemsMethodKeys =
	| "createInvoiceItem"
	| "createInvoiceItems"
	| "findInvoiceItemById"
	| "lockInvoiceItem"
	| "updateInvoiceItem"
	| "deleteInvoiceItem"
	| "listInvoiceItems"
	| "findInvoiceItemsByInvoice"
	| "deleteInvoiceItemsByInvoice";

export const createInvoiceItemsMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, InvoiceItemsMethodKeys> => {
	const {
		adapter,
		create,
		cursorPage,
		findMany,
		findOne,
		lineItemDiscount,
		lineTaxAmount,
		lockDraftInvoice,
		lockInvoiceLine,
		options,
		recalculateInvoiceTotals,
		remove,
		removeMany,
		retaxPricedLines,
		syncStandaloneInvoiceDiscountRedemptions,
		update,
	} = ctx;

	const insertLine = async (invoice: DbInvoice, item: NewInvoiceItem) => {
		if (item.currency !== invoice.currency) {
			throw new ApiError(
				`Invoice item currency ${item.currency} does not match invoice currency ${invoice.currency}`,
				"CURRENCY_MISMATCH",
				400,
				{ param: "currency" },
			);
		}
		if (item.price_id) {
			const price = await findOne("prices", [
				{ field: "id", value: stripPrefix(item.price_id) },
			]);
			if (!price) {
				throw new ApiError(
					`Price ${addPrefix("prices", item.price_id)} not found`,
					"PRICE_NOT_FOUND",
					404,
				);
			}
			const resolved = await findPriceAmountIn(
				adapter,
				item.price_id,
				invoice.currency,
			);
			if (!resolved) {
				throw new ApiError(
					`Price '${addPrefix("prices", item.price_id)}' has no amount configured for currency ${invoice.currency}`,
					"CURRENCY_MISMATCH",
					400,
					{ param: "price_id", currency: invoice.currency },
				);
			}
		}
		const amount = item.quantity * item.unit_amount;
		const discounted = item.discount_id
			? await lineItemDiscount(item.discount_id, amount, invoice.currency, {
					invoiceId: invoice.id,
					customerId: invoice.customer_id,
					priceId: item.price_id,
					subscriptionId: invoice.subscription_id,
				})
			: null;
		const discountAmount = discounted?.amount ?? 0;
		const taxed = await lineTaxAmount(
			item.price_id,
			amount - discountAmount,
			invoice,
		);
		return create("invoice_line_items", {
			invoice_id: item.invoice_id,
			description: item.description,
			quantity: item.quantity,
			unit_amount: item.unit_amount,
			amount: taxed.net !== undefined ? taxed.net + discountAmount : amount,
			discount_id: discounted?.id ?? null,
			discount_amount: discountAmount,
			tax_amount: taxed.tax,
			currency: item.currency,
			price_id: item.price_id,
			period_start: item.invoice_period_start,
			period_end: item.invoice_period_end,
			metadata: storedLineMetadata(item.metadata ?? {}),
		});
	};

	const createInvoiceItems = async (
		invoiceId: string,
		items: readonly Omit<NewInvoiceItem, "invoice_id">[],
	): Promise<InvoiceItemsResponse[]> =>
		runWithTransaction(
			adapter,
			async () => {
				const invoice = await lockDraftInvoice(invoiceId);
				const rows = [];
				for (const item of items) {
					rows.push(
						await insertLine(invoice, { ...item, invoice_id: invoiceId }),
					);
				}
				await retaxPricedLines(invoice.id);
				await syncStandaloneInvoiceDiscountRedemptions(invoice);
				await recalculateInvoiceTotals(invoice);
				const lines = new Map(
					(
						await findMany(
							"invoice_line_items",
							[
								{
									field: "id",
									value: rows.map((row) => row.id),
									operator: "in",
								},
							],
							{ limit: rows.length },
						)
					).map((line) => [line.id, line]),
				);
				return rows.map((row) => lineItemResponse(lines.get(row.id) ?? row));
			},
			{ requireTransaction: true },
		);

	return {
		createInvoiceItem: async (item) => {
			const [created] = await createInvoiceItems(item.invoice_id, [item]);
			if (!created) throw new Error("createInvoiceItems returned no line");
			return created;
		},

		createInvoiceItems,

		findInvoiceItemById: async (itemId: string) => {
			if (!isStorableLineItemId(itemId)) return null;
			const result = await findOne("invoice_line_items", [
				{ field: "id", value: itemId },
			]);
			if (!result) return null;
			return lineItemResponse(result);
		},

		lockInvoiceItem: async (itemId: string) =>
			lineItemResponse((await lockInvoiceLine(itemId)).line),

		updateInvoiceItem: async (itemId: string, data: InvoiceItemUpdateRequest) =>
			runWithTransaction(
				adapter,
				async () => {
					const { invoice, line: existing } = await lockInvoiceLine(itemId);
					if (
						data.currency !== undefined &&
						data.currency !== invoice.currency
					) {
						throw new ApiError(
							`Invoice item currency ${data.currency} does not match invoice currency ${invoice.currency}`,
							"CURRENCY_MISMATCH",
							400,
							{ param: "currency" },
						);
					}
					if (data.price_id) {
						const price = await findOne("prices", [
							{ field: "id", value: stripPrefix(data.price_id) },
						]);
						if (!price) {
							throw new ApiError(
								`Price ${addPrefix("prices", data.price_id)} not found`,
								"PRICE_NOT_FOUND",
								404,
							);
						}
						const resolved = await findPriceAmountIn(
							adapter,
							data.price_id,
							invoice.currency,
						);
						if (!resolved) {
							throw new ApiError(
								`Price '${addPrefix("prices", data.price_id)}' has no amount configured for currency ${invoice.currency}`,
								"CURRENCY_MISMATCH",
								400,
								{ param: "price_id", currency: invoice.currency },
							);
						}
					}
					const wholeSeconds = (value: Date | null) =>
						value === null ? null : Math.floor(value.getTime() / 1000);
					const movesPeriod = (
						requested: Date | null | undefined,
						stored: Date | null,
					) =>
						requested !== undefined &&
						wholeSeconds(requested) !== wholeSeconds(stored);
					if (
						existing.meter_id &&
						(movesPeriod(data.invoice_period_start, existing.period_start) ||
							movesPeriod(data.invoice_period_end, existing.period_end))
					) {
						throw new ApiError(
							`Invoice item ${addPrefix("invoice_line_items", itemId)} bills meter usage, and its period cannot change`,
							"INVOICE_ITEM_USAGE_PERIOD_FIXED",
							409,
						);
					}
					const keepsUsagePeriod = !!existing.meter_id;

					const amountChanged =
						data.quantity !== undefined || data.unit_amount !== undefined;
					const amount = amountChanged
						? (data.quantity ?? existing.quantity) *
							(data.unit_amount ?? existing.unit_amount)
						: existing.amount;
					if (!Number.isSafeInteger(amount)) {
						throw bodyValidationError(LINE_AMOUNT_LIMIT_MESSAGE);
					}
					const priceId =
						data.price_id !== undefined ? data.price_id : existing.price_id;
					const retax = amountChanged || data.price_id !== undefined;
					const previousPrice =
						existing.price_id && !amountChanged
							? await findOne("prices", [
									{ field: "id", value: existing.price_id },
								])
							: null;
					if (options.calculateLineTax && retax && !amountChanged) {
						if (
							existing.meter_id ||
							previousPrice?.model === "TIERED" ||
							previousPrice?.model === "VOLUME" ||
							previousPrice?.transform_quantity_divide_by
						) {
							throw new ApiError(
								`Invoice line item ${addPrefix("invoice_line_items", itemId)} bills usage or tiered pricing; send quantity and unit_amount with price_id`,
								"INVOICE_ITEM_AMOUNT_REQUIRED",
								409,
							);
						}
					}
					const inclusiveSplit =
						!options.calculateLineTax &&
						previousPrice?.tax_behavior === TaxBehavior.INCLUSIVE;
					const taxBase = amountChanged
						? amount
						: options.calculateLineTax
							? existing.quantity * existing.unit_amount
							: inclusiveSplit
								? existing.amount + existing.tax_amount
								: amount;
					if (!Number.isSafeInteger(taxBase)) {
						throw bodyValidationError(LINE_AMOUNT_LIMIT_MESSAGE);
					}
					const discountId =
						data.discount_id === undefined
							? existing.discount_id
							: data.discount_id && stripPrefix(data.discount_id);
					const rediscount =
						data.discount_id !== undefined ||
						(amountChanged && existing.discount_id !== null);
					const discounted =
						rediscount && discountId
							? await lineItemDiscount(discountId, taxBase, invoice.currency, {
									invoiceId: invoice.id,
									customerId: invoice.customer_id,
									priceId,
									subscriptionId: invoice.subscription_id,
								})
							: null;
					const discountAmount = rediscount
						? (discounted?.amount ?? 0)
						: existing.discount_amount;
					const retaxLine = retax || rediscount;
					const taxed = retaxLine
						? await lineTaxAmount(priceId, taxBase - discountAmount, invoice)
						: undefined;

					const result = await update(
						"invoice_line_items",
						[{ field: "id", value: itemId }],
						{
							description: data.description,
							quantity: data.quantity,
							unit_amount: data.unit_amount,
							price_id: data.price_id,
							currency: data.currency,
							period_start: keepsUsagePeriod
								? undefined
								: data.invoice_period_start,
							period_end: keepsUsagePeriod
								? undefined
								: data.invoice_period_end,
							metadata: editedLineMetadata(
								existing,
								data.metadata,
								rediscount ? discounted : undefined,
								invoice.billing_reason === InvoiceBillingReason.THRESHOLD,
							),
							...(rediscount && {
								discount_id: discounted?.id ?? null,
								discount_amount: discountAmount,
							}),
							amount:
								taxed?.net !== undefined
									? taxed.net + discountAmount
									: amountChanged ||
										  ((options.calculateLineTax || inclusiveSplit) &&
												retaxLine)
										? taxBase
										: undefined,
							tax_amount: taxed?.tax,
						},
					);
					if (!result) throw new Error(`Invoice line item ${itemId} not found`);
					if (retaxLine) await retaxPricedLines(invoice.id);
					if (rediscount) {
						await syncStandaloneInvoiceDiscountRedemptions(invoice);
					}
					await recalculateInvoiceTotals(invoice);
					const line = retaxLine
						? await findOne("invoice_line_items", [
								{ field: "id", value: itemId },
							])
						: result;
					return lineItemResponse(line ?? result);
				},
				{ requireTransaction: true },
			),

		deleteInvoiceItem: async (itemId: string) =>
			runWithTransaction(
				adapter,
				async () => {
					const { invoice } = await lockInvoiceLine(itemId);
					await remove("invoice_line_items", [{ field: "id", value: itemId }]);
					await retaxPricedLines(invoice.id);
					await syncStandaloneInvoiceDiscountRedemptions(invoice);
					await recalculateInvoiceTotals(invoice);
					return {
						id: addPrefix("invoice_line_items", itemId),
						object: "invoice_item" as const,
						deleted: true as const,
					};
				},
				{ requireTransaction: true },
			),

		listInvoiceItems: async (
			limit: number | undefined,
			starting_after: string | undefined,
			ending_before: string | undefined,
			where:
				| {
						invoice_id?: string;
						price_id?: string;
				  }
				| undefined,
		) => {
			const filters: Where[] = [];

			if (where?.invoice_id)
				filters.push({ field: "invoice_id", value: where.invoice_id });
			if (where?.price_id)
				filters.push({ field: "price_id", value: where.price_id });
			const { rows: results, hasMore } = await cursorPage(
				"invoice_line_items",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
				},
			);

			return {
				object: "list" as const,
				data: results.map(lineItemResponse),
				has_more: hasMore,
			};
		},

		findInvoiceItemsByInvoice: async (invoiceId: string) => {
			const results = await findAllInvoiceLines(findMany, [
				{ field: "invoice_id", value: invoiceId },
			]);

			return results.map(lineItemResponse);
		},

		deleteInvoiceItemsByInvoice: async (invoiceId: string) => {
			await removeMany("invoice_line_items", [
				{ field: "invoice_id", value: invoiceId },
			]);
		},
	};
};
