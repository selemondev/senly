import * as z from "zod";

import * as previous from "../../2026-11-26/api/invoice-items.schema";
import { LINE_AMOUNT_LIMIT_MESSAGE } from "../../2026-11-26/api/invoice-items.schema";
import { publishedCurrencySchema } from "./published-currency";

const hasValidInvoicePeriod = ({
	invoice_period_start,
	invoice_period_end,
}: {
	invoice_period_start?: Date | null;
	invoice_period_end?: Date | null;
}) =>
	!invoice_period_start ||
	!invoice_period_end ||
	invoice_period_start < invoice_period_end;

const hasSafeLineAmount = ({
	quantity,
	unit_amount,
}: {
	quantity?: number;
	unit_amount?: number;
}) =>
	quantity === undefined ||
	unit_amount === undefined ||
	Number.isSafeInteger(quantity * unit_amount);

export const invoiceItemSchema = previous.invoiceItemSchema.extend({
	currency: publishedCurrencySchema,
});

export const invoiceItemCreateSchema = z
	.object({
		...previous.invoiceItemCreateSchema.shape,
		currency: publishedCurrencySchema,
	})
	.refine(hasValidInvoicePeriod, {
		message: "invoice_period_start must be before invoice_period_end",
	})
	.refine(hasSafeLineAmount, { message: LINE_AMOUNT_LIMIT_MESSAGE });

const [pricedLine, customLine] = previous.invoiceLineCreateSchema.options;
const lineCurrency = publishedCurrencySchema
	.optional()
	.describe(
		"Optional. Any value other than the invoice currency returns 400 CURRENCY_MISMATCH.",
	);

export const invoiceLineCreateSchema = z.union([
	pricedLine.extend({ currency: lineCurrency }),
	z
		.strictObject({ ...customLine.shape, currency: lineCurrency })
		.refine(hasSafeLineAmount, { message: LINE_AMOUNT_LIMIT_MESSAGE }),
]);

export const invoiceItemUpdateSchema = z
	.object({
		...previous.invoiceItemUpdateSchema.shape,
		currency: publishedCurrencySchema.optional(),
	})
	.refine((data) => Object.values(data).some((val) => val !== undefined), {
		message: "At least one field must be provided",
	})
	.refine(hasValidInvoicePeriod, {
		message: "invoice_period_start must be before invoice_period_end",
	})
	.refine(hasSafeLineAmount, { message: LINE_AMOUNT_LIMIT_MESSAGE });

export const invoiceItemsResponseSchema =
	previous.invoiceItemsResponseSchema.extend({
		currency: publishedCurrencySchema,
	});

export const invoiceItemListResponseSchema =
	previous.invoiceItemListResponseSchema.extend({
		data: z.array(invoiceItemsResponseSchema),
	});

export type InvoiceItem = z.infer<typeof invoiceItemSchema>;

export type InvoiceItemCreateRequest = z.infer<typeof invoiceItemCreateSchema>;

export type InvoiceLineCreateRequest = z.infer<typeof invoiceLineCreateSchema>;

export type InvoiceItemUpdateRequest = z.infer<typeof invoiceItemUpdateSchema>;

export type InvoiceItemsResponse = z.infer<typeof invoiceItemsResponseSchema>;

export type InvoiceItemListResponse = z.infer<
	typeof invoiceItemListResponseSchema
>;
