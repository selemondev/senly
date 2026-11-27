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
	id: z.uuid({ version: "v7" }).optional(),
	phone_number: PhoneNumberSchema.optional(),
	first_name: z.string().trim().min(1, "First name is required").max(50),
	last_name: z.string().min(1).max(50).optional(),
	email: z.email("Enter a valid email address"),
	external_id: ExternalIdSchema.optional(),
	metadata: MetadataSchema.optional(),
	/** IANA time zone for the customer's new subscriptions. */
	time_zone: z.string().max(64).optional(),
	/** Puts the customer on a test clock; set only here, never by update. */
	test_clock_id: TestClockIdSchema.optional(),
});

export const customerRetrieveSchema = z.object({
	id: CustomerIdSchema,
});

/** `external_id` can be changed or cleared. */
export const customerUpdateSchema = z
	.object({
		first_name: z.string().trim().min(1).max(50).optional(),
		last_name: z.string().min(1).max(50).optional(),
		email: z.email("Enter a valid email address").optional(),
		phone_number: PhoneNumberSchema.optional(),
		default_payment_method: PaymentMethodIdSchema.optional(),
		external_id: ExternalIdSchema.nullable().optional(),
		time_zone: z.string().max(64).nullable().optional(),
		metadata: MetadataSchema.optional(),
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
		email: z.email("Enter a valid email address").optional(),
		phone_number: PhoneNumberSchema.optional(),
		external_id: ExternalIdSchema.optional(),
		balance_gt: z.coerce
			.number()
			.int()
			.min(0)
			.max(Number.MAX_SAFE_INTEGER)
			.optional(),
		currency: publishedCurrencySchema.optional(),
		test_clock_id: TestClockIdSchema.optional(),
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
