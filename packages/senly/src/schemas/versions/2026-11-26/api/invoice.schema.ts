import {
	CollectionMethod,
	InvoiceBillingReason,
	InvoiceStatus,
} from "@senly/shared";
import * as z from "zod";

import { PARTIAL_PAYMENTS_SETTINGS } from "@/core/invoices/partial-payments";
import { metadataSchema } from "@/core/utils/metadata";
import { prefixedIdSchema, publicIdSchema } from "@/core/utils/public-id";

import {
	INVOICE_CREATE_LINES_LIMIT,
	invoiceLineCreateSchema,
} from "./invoice-items.schema";
import { publishedCurrencySchema } from "./published-currency";
import { reportingValueSchema } from "./reporting.schema";

const CustomerIdSchema = publicIdSchema("cus");
const SubscriptionIdSchema = publicIdSchema("sub");
const PaymentMethodIdSchema = publicIdSchema("pm");
const InvoiceIdSchema = publicIdSchema("in");
const InvoiceLineItemIdSchema = prefixedIdSchema("il");
const PriceIdSchema = publicIdSchema("price");
const PaymentIntentIdSchema = publicIdSchema("pi");
const TestClockIdSchema = publicIdSchema("clock");
const MetadataSchema = metadataSchema;
const InvoicePeriodSchema = z.object({
	start: z.number().nullable(),
	end: z.number().nullable(),
});

// SAFETY: InvoiceStatus is a non-empty string enum.
const InvoiceStatusSchema = z.enum(
	Object.values(InvoiceStatus) as [string, ...string[]],
);
// SAFETY: CollectionMethod is a non-empty string enum.
const CollectionMethodSchema = z.enum(
	Object.values(CollectionMethod) as [string, ...string[]],
);
const PartialPaymentsSchema = z.enum(PARTIAL_PAYMENTS_SETTINGS);
// SAFETY: InvoiceBillingReason is a non-empty string enum.
const InvoiceBillingReasonSchema = z.enum(
	Object.values(InvoiceBillingReason) as [string, ...string[]],
);

export const invoiceRetrieveRequestSchema = z.object({
	id: InvoiceIdSchema,
});

export const invoiceCreateRequestSchema = z
	.object({
		customer_id: CustomerIdSchema.describe("The customer this invoice is for."),
		currency: publishedCurrencySchema.describe(
			"Three-letter ISO currency code.",
		),
		subscription_id: SubscriptionIdSchema.optional().describe(
			"Optional subscription this invoice is associated with.",
		),
		collection_method: CollectionMethodSchema.default(
			CollectionMethod.CHARGE_AUTOMATICALLY,
		),
		days_until_due: z
			.number()
			.int()
			.positive()
			.optional()
			.describe("Required when collection_method is SEND_INVOICE."),
		description: z.string().optional(),
		partial_payments: PartialPaymentsSchema.optional().describe(
			"Whether the open invoice accepts payments smaller than its amount due. Omitted or null follows the instance option invoices.partialPayments.",
		),
		metadata: MetadataSchema.optional(),
		lines: z
			.array(invoiceLineCreateSchema)
			.min(1)
			.max(INVOICE_CREATE_LINES_LIMIT)
			.optional()
			.describe(
				"Line items to add to the invoice. Each line takes the invoice currency; a line or price in another currency returns 400 CURRENCY_MISMATCH.",
			),
		finalize: z
			.boolean()
			.optional()
			.describe(
				"Finalize the invoice after its lines are added. The invoice is OPEN, or PAID when the customer balance covers it.",
			),
		send: z
			.boolean()
			.optional()
			.describe(
				"Email the finalized invoice to the customer with a payment link, as POST /invoices/:id/send does, and send the invoice.sent event once the email is queued. Requires finalize: true. When the email cannot be queued, the invoice stays created and finalized and the request returns 503; a retry with the same Idempotency-Key sends it once.",
			),
	})
	.refine(
		(data) =>
			data.collection_method !== CollectionMethod.SEND_INVOICE ||
			data.days_until_due,
		{
			message:
				"days_until_due is required when collection_method is SEND_INVOICE",
		},
	)
	.refine((data) => !data.send || data.finalize, {
		message: "send requires finalize: true",
		path: ["send"],
	});

export const invoiceUpdateRequestSchema = z
	.object({
		description: z.string().optional(),
		collection_method: CollectionMethodSchema.optional(),
		days_until_due: z.number().int().positive().optional(),
		auto_advance: z
			.boolean()
			.optional()
			.describe(
				"Whether to auto-finalize and auto-charge, and send due-date reminders.",
			),
		partial_payments: PartialPaymentsSchema.nullable()
			.optional()
			.describe(
				"Whether the open invoice accepts payments smaller than its amount due. Omitted or null follows the instance option invoices.partialPayments.",
			),
		metadata: MetadataSchema.optional(),
	})
	.refine((data) => Object.values(data).some((val) => val !== undefined), {
		message: "At least one field must be provided",
	})
	.refine(
		(data) =>
			data.collection_method !== CollectionMethod.SEND_INVOICE ||
			data.days_until_due !== undefined,
		{
			message:
				"days_until_due is required when collection_method is SEND_INVOICE",
		},
	);

export const invoiceFinalizeRequestSchema = z.object({
	auto_advance: z
		.boolean()
		.optional()
		.describe(
			"Whether to auto-charge the invoice after finalizing, and send due-date reminders.",
		),
});

export const invoicePayRequestSchema = z.object({
	payment_method_id: PaymentMethodIdSchema.optional().describe(
		"Override the default payment method for this payment attempt.",
	),
	amount: z
		.number()
		.optional()
		.describe(
			"Amount to charge in minor units, in whole shillings. Defaults to amount_due. A smaller amount pays an instalment and leaves the invoice OPEN with the rest due.",
		),
});

export const invoiceVatBadDebtReliefRequestSchema = z.object({
	actor: z.string().trim().min(1).max(255),
	note: z.string().trim().min(1).max(2000),
});

export const vatBadDebtReliefResponseSchema = z.object({
	id: publicIdSchema("vbdr"),
	object: z.literal("vat_bad_debt_relief"),
	invoice_id: InvoiceIdSchema,
	currency: publishedCurrencySchema,
	amount: z.number().int().positive(),
	actor: z.string(),
	note: z.string(),
	recorded_at: z.number().int(),
	created_at: z.number().int(),
});

export const invoiceListRequestSchema = z
	.object({
		customer_id: CustomerIdSchema.optional(),
		subscription_id: SubscriptionIdSchema.optional(),
		status: InvoiceStatusSchema.optional(),
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: InvoiceIdSchema.optional(),
		ending_before: InvoiceIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const invoiceItemResponseSchema = z.object({
	id: InvoiceLineItemIdSchema,
	object: z.literal("invoice_item"),
	price_id: PriceIdSchema.nullable(),
	description: z.string(),
	quantity: z.number().int().nonnegative(),
	unit_amount: z.number().int(),
	amount: z.number().int(),
	currency: publishedCurrencySchema,
	period: InvoicePeriodSchema,
	metadata: MetadataSchema.optional(),
	created_at: z.number().int(),
	updated_at: z.number().int().nullable(),
});

const ExternalReferenceMetadataSchema = z.record(
	z.string().min(1).max(40),
	z.string().max(500),
);

export const invoiceExternalReferenceSchema = z.object({
	id: z.string().nullable(),
	url: z.string().nullable(),
	status: z.string(),
	metadata: ExternalReferenceMetadataSchema,
	updated_at: z.number().int(),
});

export const invoiceExternalReferenceInputSchema = z.object({
	id: z.string().min(1).max(255).nullable().optional(),
	url: z
		.url({ protocol: /^https?$/ })
		.max(2048)
		.nullable()
		.optional(),
	status: z.string().min(1).max(64),
	metadata: ExternalReferenceMetadataSchema.refine(
		(value) => Object.keys(value).length <= 20,
		{ message: "metadata holds at most 20 keys" },
	).optional(),
});

export const invoiceResponseSchema = z.object({
	id: InvoiceIdSchema,
	object: z.literal("invoice"),
	customer_id: CustomerIdSchema,
	subscription_id: SubscriptionIdSchema.nullable(),
	payment_method_id: PaymentMethodIdSchema.nullable(),
	payment_intent_id: PaymentIntentIdSchema.nullable(),
	status: InvoiceStatusSchema,
	number: z.string().nullable(),
	subtotal: z.number().int(),
	tax: z.number().int(),
	discount: z.number().int(),
	total: z.number().int(),
	amount_paid: z.number().int(),
	balance_applied: z.number().int().nonnegative(),
	amount_credited: z.number().int().nonnegative(),
	tax_credited: z.number().int().nonnegative(),
	amount_due: z.number().int(),
	amount_remaining: z.number().int(),
	partial_payments: PartialPaymentsSchema.nullable(),
	currency: publishedCurrencySchema,
	customer_name: z.string().nullable(),
	customer_email: z.email().nullable(),
	customer_phone: z.string().nullable(),
	lines: z.array(invoiceItemResponseSchema),
	period: InvoicePeriodSchema,
	period_start: z.number().int().nullable(),
	period_end: z.number().int().nullable(),
	due_date: z.number().nullable(),
	collection_method: CollectionMethodSchema,
	billing_reason: InvoiceBillingReasonSchema.nullable(),
	auto_advance: z.boolean(),
	attempt_count: z.number().int(),
	next_payment_attempt: z.number().nullable(),
	description: z.string().nullable(),
	mode: z.enum(["live", "test"]),
	test_clock_id: TestClockIdSchema.nullable(),
	metadata: MetadataSchema.optional(),
	reporting: reportingValueSchema.nullable(),
	external_references: z.record(z.string(), invoiceExternalReferenceSchema),
	created_at: z.number().int(),
	updated_at: z.number().int().nullable(),
	finalized_at: z.number().int().nullable(),
	paid_at: z.number().int().nullable(),
	voided_at: z.number().int().nullable(),
	marked_uncollectible_at: z.number().int().nullable(),
});

export const invoiceListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(invoiceResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export type InvoiceCreateRequest = z.infer<typeof invoiceCreateRequestSchema>;
export type InvoiceDraftCreateRequest = Omit<
	InvoiceCreateRequest,
	"lines" | "finalize" | "send"
>;
export type InvoiceUpdateRequest = z.infer<typeof invoiceUpdateRequestSchema>;
export type InvoiceFinalizeRequest = z.infer<
	typeof invoiceFinalizeRequestSchema
>;
export type InvoicePayRequest = z.infer<typeof invoicePayRequestSchema>;
export type InvoiceVatBadDebtReliefRequest = z.infer<
	typeof invoiceVatBadDebtReliefRequestSchema
>;
export type VatBadDebtReliefResponse = z.infer<
	typeof vatBadDebtReliefResponseSchema
>;
export type InvoiceListRequest = z.infer<typeof invoiceListRequestSchema>;
export type InvoiceItemResponse = z.infer<typeof invoiceItemResponseSchema>;
export type InvoiceResponse = z.infer<typeof invoiceResponseSchema>;
export type InvoiceListResponse = z.infer<typeof invoiceListResponseSchema>;
export type InvoiceExternalReference = z.infer<
	typeof invoiceExternalReferenceSchema
>;
export type InvoiceExternalReferenceInput = z.input<
	typeof invoiceExternalReferenceInputSchema
>;
