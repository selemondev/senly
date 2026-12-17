import * as z from "zod";

import { INVOICE_ROUNDING_DESCRIPTION } from "@/core/db/adapters/internal/adapter-constants";
import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";

import { publishedCurrencySchema } from "./published-currency";

const InvoiceIdSchema = publicIdSchema("in");
const PriceIdSchema = publicIdSchema("price");
const DiscountIdSchema = publicIdSchema("di");
const InvoiceLineItemIdSchema = z
	.string()
	.regex(/^il_[1-9]\d*$/, "Expected a numeric invoice line-item ID");
const MerchantLineDescriptionSchema = z
	.string()
	.min(1)
	.refine((description) => description !== INVOICE_ROUNDING_DESCRIPTION, {
		message: `"${INVOICE_ROUNDING_DESCRIPTION}" is reserved for the line Senly adds to round an invoice to a whole unit; use another description`,
	});
const InvoiceItemMetadataSchema = metadataSchema;
const IntegerSchema = z.number().int();
const PositiveIntegerSchema = IntegerSchema.min(1).max(2_147_483_647);
const NonNegativeIntegerSchema = IntegerSchema.min(0);
const InvoiceLineItemIdRequestSchema = z.object({
	id: InvoiceLineItemIdSchema,
});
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
export const LINE_AMOUNT_LIMIT_MESSAGE = `quantity multiplied by unit_amount must be at most ${Number.MAX_SAFE_INTEGER}`;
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

export const invoiceItemSchema = z.object({
	invoice_id: InvoiceIdSchema,
	price_id: PriceIdSchema.optional(),

	description: z.string().optional(),

	quantity: z.number().int().min(1).max(2_147_483_647).default(1),
	unit_amount: NonNegativeIntegerSchema.default(0),
	amount: NonNegativeIntegerSchema.default(0),

	currency: publishedCurrencySchema,

	invoice_period_start: z.coerce.date().optional(),
	invoice_period_end: z.coerce.date().optional(),

	invoice_proration: z.boolean().default(false),

	metadata: InvoiceItemMetadataSchema.optional(),
});

export const invoiceItemCreateSchema = z
	.object({
		invoice_id: InvoiceIdSchema,
		description: MerchantLineDescriptionSchema,
		quantity: PositiveIntegerSchema.default(1),
		unit_amount: NonNegativeIntegerSchema,
		price_id: PriceIdSchema.optional(),
		discount_id: DiscountIdSchema.optional(),
		currency: publishedCurrencySchema,
		invoice_period_start: z.coerce.date().optional(),
		invoice_period_end: z.coerce.date().optional(),
		metadata: InvoiceItemMetadataSchema.optional(),
	})
	.refine(hasValidInvoicePeriod, {
		message: "invoice_period_start must be before invoice_period_end",
	})
	.refine(hasSafeLineAmount, { message: LINE_AMOUNT_LIMIT_MESSAGE });

export const INVOICE_CREATE_LINES_LIMIT = 100;

const invoiceLineSharedFields = {
	quantity: PositiveIntegerSchema.default(1),
	currency: publishedCurrencySchema
		.optional()
		.describe(
			"Optional. Any value other than the invoice currency returns 400 CURRENCY_MISMATCH.",
		),
	discount_id: DiscountIdSchema.optional().describe(
		"A discount to apply to this line, as POST /invoice_line_items applies it. A fixed-amount discount with no amount in the invoice currency returns 400 CURRENCY_MISMATCH.",
	),
	metadata: InvoiceItemMetadataSchema.optional(),
};

export const invoiceLineCreateSchema = z.union([
	z
		.object({
			price_id: PriceIdSchema.describe(
				"A FLAT or PER_UNIT price with an amount in the invoice currency. The line takes its unit amount and, without a description, the product name.",
			),
			description: MerchantLineDescriptionSchema.optional(),
			...invoiceLineSharedFields,
		})
		.strict(),
	z
		.object({
			unit_amount: NonNegativeIntegerSchema.describe(
				"Amount of one unit in minor units of the invoice currency.",
			),
			description: MerchantLineDescriptionSchema,
			...invoiceLineSharedFields,
		})
		.strict()
		.refine(hasSafeLineAmount, { message: LINE_AMOUNT_LIMIT_MESSAGE }),
]);

export const invoiceItemUpdateSchema = z
	.object({
		price_id: PriceIdSchema.nullable().optional(),
		discount_id: DiscountIdSchema.nullable().optional(),
		description: MerchantLineDescriptionSchema.optional(),
		quantity: PositiveIntegerSchema.optional(),
		unit_amount: NonNegativeIntegerSchema.optional(),
		currency: publishedCurrencySchema.optional(),
		invoice_period_start: z.coerce.date().nullable().optional(),
		invoice_period_end: z.coerce.date().nullable().optional(),
		metadata: InvoiceItemMetadataSchema.nullable().optional(),
	})
	.refine((data) => Object.values(data).some((val) => val !== undefined), {
		message: "At least one field must be provided",
	})
	.refine(hasValidInvoicePeriod, {
		message: "invoice_period_start must be before invoice_period_end",
	})
	.refine(hasSafeLineAmount, { message: LINE_AMOUNT_LIMIT_MESSAGE });

export const invoiceItemRetrieveSchema = InvoiceLineItemIdRequestSchema;

export const invoiceItemDeleteSchema = InvoiceLineItemIdRequestSchema;

export const invoiceItemListSchema = z
	.object({
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: InvoiceLineItemIdSchema.optional(),
		ending_before: InvoiceLineItemIdSchema.optional(),
		invoice_id: InvoiceIdSchema.optional(),
		price_id: PriceIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const invoiceItemsResponseSchema = z.object({
	id: z.string(),
	object: z.literal("invoice_item"),
	invoice_id: InvoiceIdSchema,
	price_id: PriceIdSchema.nullable(),
	discount_id: DiscountIdSchema.nullable(),
	description: z.string(),
	quantity: IntegerSchema,
	unit_amount: IntegerSchema,
	amount: IntegerSchema,
	discount_amount: NonNegativeIntegerSchema,
	tax_amount: NonNegativeIntegerSchema,
	currency: publishedCurrencySchema,
	invoice_period_start: IntegerSchema.nullable(),
	invoice_period_end: IntegerSchema.nullable(),
	metadata: InvoiceItemMetadataSchema,
	created_at: IntegerSchema,
});

export const invoiceItemListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(invoiceItemsResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export const invoiceItemDeleteResponseSchema = z.object({
	id: InvoiceLineItemIdSchema,
	object: z.literal("invoice_item"),
	deleted: z.literal(true),
});

export type InvoiceItem = z.infer<typeof invoiceItemSchema>;
export type InvoiceItemCreateRequest = z.infer<typeof invoiceItemCreateSchema>;
export type InvoiceLineCreateRequest = z.infer<typeof invoiceLineCreateSchema>;
export type InvoiceItemRetrieveRequest = z.infer<
	typeof invoiceItemRetrieveSchema
>;
export type InvoiceItemUpdateRequest = z.infer<typeof invoiceItemUpdateSchema>;
export type InvoiceItemDeleteRequest = z.infer<typeof invoiceItemDeleteSchema>;
export type InvoiceItemListRequest = z.infer<typeof invoiceItemListSchema>;

export type InvoiceItemsResponse = z.infer<typeof invoiceItemsResponseSchema>;
export type InvoiceItemListResponse = z.infer<
	typeof invoiceItemListResponseSchema
>;
export type InvoiceItemDeleteResponse = z.infer<
	typeof invoiceItemDeleteResponseSchema
>;
