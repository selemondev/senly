import * as z from "zod";

import { INVOICE_CREATE_LINES_LIMIT } from "../../2026-11-26/api/invoice-items.schema";
import * as previous from "../../2026-11-26/api/invoice.schema";
import { invoiceLineCreateSchema } from "./invoice-items.schema";
import { publishedCurrencySchema } from "./published-currency";

export const invoiceCreateRequestSchema = z
	.object({
		...previous.invoiceCreateRequestSchema.shape,
		currency: publishedCurrencySchema.describe(
			"Three-letter ISO currency code.",
		),
		lines: z
			.array(invoiceLineCreateSchema)
			.min(1)
			.max(INVOICE_CREATE_LINES_LIMIT)
			.optional()
			.describe(
				"Line items to add to the invoice. Each line takes the invoice currency; a line or price in another currency returns 400 CURRENCY_MISMATCH.",
			),
	})
	.refine((data) => !data.send || data.finalize, {
		message: "send requires finalize: true",
		path: ["send"],
	});

export const vatBadDebtReliefResponseSchema =
	previous.vatBadDebtReliefResponseSchema.extend({
		currency: publishedCurrencySchema,
	});

export const invoiceItemResponseSchema =
	previous.invoiceItemResponseSchema.extend({
		currency: publishedCurrencySchema,
	});

export const invoiceResponseSchema = previous.invoiceResponseSchema.extend({
	currency: publishedCurrencySchema,
	lines: z.array(invoiceItemResponseSchema),
});

export const invoiceListResponseSchema =
	previous.invoiceListResponseSchema.extend({
		data: z.array(invoiceResponseSchema),
	});

export type InvoiceCreateRequest = z.infer<typeof invoiceCreateRequestSchema>;

export type InvoiceDraftCreateRequest = Omit<
	InvoiceCreateRequest,
	"lines" | "finalize" | "send"
>;

export type VatBadDebtReliefResponse = z.infer<
	typeof vatBadDebtReliefResponseSchema
>;

export type InvoiceItemResponse = z.infer<typeof invoiceItemResponseSchema>;

export type InvoiceResponse = z.infer<typeof invoiceResponseSchema>;

export type InvoiceListResponse = z.infer<typeof invoiceListResponseSchema>;
