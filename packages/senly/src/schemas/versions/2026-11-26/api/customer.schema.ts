import { E164_PHONE_MESSAGE, E164_PHONE_PATTERN } from "@senly/shared";
import * as z from "zod";

import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";

import { publishedCurrencySchema } from "./published-currency";

export const MetadataSchema = metadataSchema;
export type Metadata = z.infer<typeof MetadataSchema>;

const CustomerIdSchema = publicIdSchema("cus");
const PaymentMethodIdSchema = publicIdSchema("pm");
const TestClockIdSchema = publicIdSchema("clock");

const PhoneNumberSchema = z
	.string()
	.regex(E164_PHONE_PATTERN, E164_PHONE_MESSAGE);

const ExternalIdSchema = z
	.string()
	.min(1, "External ID cannot be empty")
	.max(255, "External ID must be 255 characters or fewer");

/** `id` is optional; `external_id` need not follow Senly's ID format. */
export const customerCreateSchema = z.object({
	id: z
		.uuid({ version: "v7" })
		.optional()
		.describe("Optional custom ID (UUIDv7)"),
	phone_number: PhoneNumberSchema.optional().describe(
		"Kenyan phone number in E.164 format",
	),
	first_name: z
		.string()
		.trim()
		.min(1, "First name is required")
		.max(50)
		.describe("Customer's first name"),
	last_name: z
		.string()
		.min(1)
		.max(50)
		.optional()
		.describe("Customer's last name"),
	email: z
		.email("Enter a valid email address")
		.describe("Customer's email address"),
	external_id: ExternalIdSchema.optional().describe(
		"Customer identifier in an external system",
	),
	metadata: MetadataSchema.optional().describe("Arbitrary key-value pairs"),
	time_zone: z
		.string()
		.max(64)
		.optional()
		.describe(
			"IANA time zone for the customer's new subscriptions, such as Africa/Nairobi",
		),
	test_clock_id: TestClockIdSchema.optional().describe(
		"Test clock to put the customer on; it can't change later",
	),
});

export const customerRetrieveSchema = z.object({
	id: CustomerIdSchema,
});

/** `external_id` can be changed or cleared. */
export const customerUpdateSchema = z
	.object({
		first_name: z
			.string()
			.trim()
			.min(1)
			.max(50)
			.optional()
			.describe("Customer's first name"),
		last_name: z
			.string()
			.min(1)
			.max(50)
			.optional()
			.describe("Customer's last name"),
		email: z
			.email("Enter a valid email address")
			.optional()
			.describe("Customer's email address"),
		phone_number: PhoneNumberSchema.optional().describe(
			"Kenyan phone number in E.164 format",
		),
		default_payment_method: PaymentMethodIdSchema.optional().describe(
			"Default payment method for the customer",
		),
		external_id: ExternalIdSchema.nullable()
			.optional()
			.describe(
				"Customer identifier in an external system; set null to clear it",
			),
		time_zone: z
			.string()
			.max(64)
			.nullable()
			.optional()
			.describe(
				"IANA time zone for the customer's new subscriptions, such as Europe/London; set null to use the default zone",
			),
		metadata: MetadataSchema.optional().describe("Arbitrary key-value pairs"),
		test_clock_id: z.string().nullable().optional(),
	})
	.refine((data) => Object.values(data).some((value) => value !== undefined), {
		message: "At least one field must be provided",
	});

export const customerDeleteSchema = z.object({
	id: CustomerIdSchema,
});

/** `external_id` lets applications find a customer without its Senly ID. */
export const customerListSchema = z
	.object({
		limit: z.coerce.number().int().positive().max(100).optional(),
		starting_after: CustomerIdSchema.optional(),
		ending_before: CustomerIdSchema.optional(),
		email: z
			.email("Enter a valid email address")
			.optional()
			.describe("Filter by exact email address."),
		phone_number: PhoneNumberSchema.optional().describe(
			"Filter by exact phone number.",
		),
		external_id: ExternalIdSchema.optional().describe(
			"Filter by exact external identifier.",
		),
		balance_gt: z.coerce
			.number()
			.int()
			.min(0)
			.max(Number.MAX_SAFE_INTEGER)
			.optional()
			.describe(
				"Return only customers whose balance in cents is above this amount. balance_gt=0 lists the customers who hold credit.",
			),
		currency: publishedCurrencySchema
			.optional()
			.describe("Filter balance_gt to a single currency."),
		test_clock_id: TestClockIdSchema.optional().describe(
			"Return only the customers on this test clock, such as clock_01923f3a-7c2e-7000-8000-000000000004.",
		),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const customerResponseSchema = z.object({
	id: CustomerIdSchema,
	object: z.literal("customer"),
	phone_number: z.string().nullable(),
	first_name: z.string(),
	last_name: z.string().nullable(),
	email: z.string(),
	external_id: z.string().nullable(),
	time_zone: z.string().nullable(),
	account_reference: z.string().nullable(),
	default_payment_method: PaymentMethodIdSchema.nullable(),
	mode: z.enum(["live", "test"]),
	test_clock_id: TestClockIdSchema.nullable(),
	balances: z
		.partialRecord(publishedCurrencySchema, z.number().int().nonnegative())
		.default({}),
	deleted: z.boolean().default(false),
	deleted_at: z.number().nullable(),
	metadata: MetadataSchema.optional(),
	created_at: z.number(),
	updated_at: z.number().nullable(),
});

export const customerListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(customerResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export const customerDeleteResponseSchema = z.object({
	id: CustomerIdSchema,
	object: z.literal("customer"),
	deleted: z.literal(true),
});

export const customerAnonymizeResponseSchema = z.object({
	id: CustomerIdSchema,
	object: z.literal("customer"),
	anonymized: z.literal(true),
	anonymized_at: z.number().int(),
	removed: z.object({
		payment_attempts: z.number().int().nonnegative(),
		payment_receipts: z.number().int().nonnegative(),
		refunds: z.number().int().nonnegative(),
		payment_methods: z.number().int().nonnegative(),
		events: z.number().int().nonnegative(),
		webhook_deliveries: z.number().int().nonnegative(),
	}),
});

export const customerExportResponseSchema = z.object({
	object: z.literal("customer_export"),
	exported_at: z.number().int(),
	customer: z.object({
		id: CustomerIdSchema,
		email: z.string(),
		first_name: z.string(),
		last_name: z.string().nullable(),
		phone_number: z.string().nullable(),
		external_id: z.string().nullable(),
		time_zone: z.string().nullable(),
		account_reference: z.string().nullable(),
		metadata: MetadataSchema,
		deleted: z.boolean(),
		deleted_at: z.number().int().nullable(),
		created_at: z.number().int(),
		updated_at: z.number().int().nullable(),
	}),
	payment_methods: z.array(
		z.object({
			id: PaymentMethodIdSchema,
			provider: z.string(),
			payer_type: z.string(),
			payer_identifier: z.string(),
			is_default: z.boolean(),
			deleted: z.boolean(),
			created_at: z.number().int(),
		}),
	),
	payment_attempts: z.array(
		z.object({
			id: publicIdSchema("pat"),
			payment_intent_id: publicIdSchema("pi"),
			provider: z.string(),
			network: z.string(),
			flow: z.string(),
			status: z.string(),
			amount: z.number().int(),
			currency: z.string(),
			asset_id: z.string(),
			asset_symbol: z.string(),
			asset_amount: z.string(),
			provider_reference: z.string().nullable(),
			payer_type: z.string().nullable(),
			payer_identifier: z.string().nullable(),
			payer_removed_at: z.number().int().nullable(),
			receipt_id: publicIdSchema("rcpt").nullable(),
			created_at: z.number().int(),
		}),
	),
	payment_receipts: z.array(
		z.object({
			id: publicIdSchema("rcpt"),
			provider: z.string(),
			network: z.string(),
			provider_transaction_id: z.string(),
			payment_reference: z.string(),
			amount: z.number().int(),
			currency: z.string(),
			asset_id: z.string(),
			asset_amount: z.string(),
			status: z.string(),
			payment_intent_id: publicIdSchema("pi").nullable(),
			matched_invoice_id: publicIdSchema("in").nullable(),
			transaction_record_id: publicIdSchema("txn").nullable(),
			payer_type: z.string().nullable(),
			payer_identifier: z.string().nullable(),
			payer_phone_number: z.string(),
			payer_removed_at: z.number().int().nullable(),
			occurred_at: z.number().int(),
			settled_at: z.number().int().nullable(),
			created_at: z.number().int(),
		}),
	),
	transactions: z.array(
		z.object({
			id: publicIdSchema("txn"),
			payment_intent_id: publicIdSchema("pi"),
			provider: z.string(),
			provider_reference: z.string().nullable(),
			type: z.string(),
			status: z.string(),
			amount: z.number().int(),
			currency: z.string(),
			created_at: z.number().int(),
		}),
	),
	refunds: z.array(
		z.object({
			id: publicIdSchema("ref"),
			payment_intent_id: publicIdSchema("pi"),
			transaction_id: publicIdSchema("txn").nullable(),
			provider: z.string(),
			provider_reference: z.string().nullable(),
			status: z.string(),
			amount: z.number().int(),
			currency: z.string(),
			reason: z.string(),
			payer_type: z.string().nullable(),
			payer_identifier: z.string().nullable(),
			payer_removed_at: z.number().int().nullable(),
			created_at: z.number().int(),
		}),
	),
	payouts: z.array(
		z.object({
			id: publicIdSchema("po"),
			provider: z.string(),
			provider_reference: z.string().nullable(),
			status: z.string(),
			amount: z.number().int(),
			currency: z.string(),
			recipient_identifier: z.string(),
			created_at: z.number().int(),
		}),
	),
	meter_credits: z.array(
		z.object({
			id: publicIdSchema("cmc"),
			meter_id: publicIdSchema("mtr"),
			amount: z.number().int(),
			remaining: z.number().int().nullable(),
			revoked: z.number().int().nullable(),
			benefit_grant_id: publicIdSchema("bgr").nullable(),
			description: z.string().nullable(),
			expires_at: z.number().int().nullable(),
			created_at: z.number().int(),
			adjustments: z.array(
				z.object({
					id: publicIdSchema("cmca"),
					amount: z.number().int(),
					reason: z.string(),
					created_at: z.number().int(),
				}),
			),
		}),
	),
	limit_usage_counters: z.array(
		z.object({
			counter_key: z.string(),
			used: z.number().int(),
			created_at: z.number().int(),
			updated_at: z.number().int().nullable(),
			changes: z.array(
				z.object({
					operation: z.enum(["add", "set"]),
					amount: z.number().int(),
					used_after: z.number().int(),
					created_at: z.number().int(),
				}),
			),
		}),
	),
});

export type CustomerCreate = z.infer<typeof customerCreateSchema>;
export type CustomerRetrieve = z.infer<typeof customerRetrieveSchema>;
export type CustomerUpdate = z.infer<typeof customerUpdateSchema>;
export type CustomerDelete = z.infer<typeof customerDeleteSchema>;
export type CustomerList = z.infer<typeof customerListSchema>;
export type CustomerResponse = z.infer<typeof customerResponseSchema>;
export type CustomerListResponse = z.infer<typeof customerListResponseSchema>;
export type CustomerDeleteResponse = z.infer<
	typeof customerDeleteResponseSchema
>;
export type CustomerAnonymizeResponse = z.infer<
	typeof customerAnonymizeResponseSchema
>;
export type CustomerExportResponse = z.infer<
	typeof customerExportResponseSchema
>;
