/**
 * Customer schemas.
 *
 * Identity model:
 * - `id` is Senly's canonical customer identifier. Callers may optionally
 *   provide their own UUIDv7; otherwise Senly generates one.
 * - Public customer IDs are returned with the `cus_` prefix.
 * - `external_id` links a Senly customer to an identifier owned by the
 *   integrating application or another system, such as Clerk, Supabase,
 *   Auth0, Firebase, a CRM, or a legacy database.
 */
import * as z from "zod";

import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";

export const MetadataSchema = metadataSchema;
export type Metadata = z.infer<typeof MetadataSchema>;

const CustomerIdSchema = publicIdSchema("cus");
const PaymentMethodIdSchema = publicIdSchema("pm");

const PhoneNumberSchema = z
	.string()
	.regex(/^\+254\d{9}$/, "Enter a Kenyan number as +254 followed by 9 digits");

const ExternalIdSchema = z
	.string()
	.min(1, "External ID cannot be empty")
	.max(255, "External ID must be 255 characters or fewer");

/**
 * Create a customer.
 *
 * `id` is optional so Senly can generate the UUIDv7 by default.
 * Advanced callers may provide their own UUIDv7 when they need to know
 * the customer identity before persistence.
 *
 * `external_id` belongs to the integrating system and does not need to
 * follow Senly's UUID or public-ID format.
 */
export const customerCreateSchema = z.object({
	id: z.uuid({ version: "v7" }).optional(),
	phone_number: PhoneNumberSchema.optional(),
	first_name: z.string().min(1, "First name is required").max(50),
	last_name: z.string().min(1).max(50).optional(),
	email: z.email("Enter a valid email address"),
	external_id: ExternalIdSchema.optional(),
	metadata: MetadataSchema.optional(),
});

export const customerRetrieveSchema = z.object({
	id: CustomerIdSchema,
});

/**
 * Mutable customer fields.
 *
 * The Senly customer `id` is intentionally immutable.
 * `external_id` can change because applications may migrate identity
 * providers or reconnect a customer to another external system.
 */
export const customerUpdateSchema = z
	.object({
		first_name: z.string().min(1).max(50).optional(),
		last_name: z.string().min(1).max(50).optional(),
		email: z.email("Enter a valid email address").optional(),
		phone_number: PhoneNumberSchema.optional(),
		default_payment_method: PaymentMethodIdSchema.optional(),
		external_id: ExternalIdSchema.nullable().optional(),
		metadata: MetadataSchema.optional(),
	})
	.refine((data) => Object.values(data).some((value) => value !== undefined), {
		message: "At least one field must be provided",
	});

export const customerDeleteSchema = z.object({
	id: CustomerIdSchema,
});

/**
 * List customers.
 *
 * `external_id` allows applications to resolve their own user/customer
 * identity directly through Senly without knowing the Senly customer ID.
 */
export const customerListSchema = z
	.object({
		limit: z.coerce.number().int().positive().max(100).optional(),
		starting_after: CustomerIdSchema.optional(),
		ending_before: CustomerIdSchema.optional(),
		email: z.email("Enter a valid email address").optional(),
		phone_number: PhoneNumberSchema.optional(),
		external_id: ExternalIdSchema.optional(),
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
	default_payment_method: PaymentMethodIdSchema.nullable(),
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
