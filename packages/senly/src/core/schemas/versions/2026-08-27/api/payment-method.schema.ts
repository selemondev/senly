/**
 * Refactor notes:
 * - Reused shared phone-number and metadata schemas across payment-method payloads.
 * - Kept the validation contract unchanged.
 */

import { PaymentProviders, Providers } from "@senly/shared";
import * as z from "zod";
import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";

const PaymentProviderSchema = z.enum(
	Object.values(Providers) as [string, ...string[]],
);
const CustomerIdSchema = publicIdSchema("cus");
const PaymentMethodIdSchema = publicIdSchema("pm");
const PhoneNumberSchema = z.string().regex(/^\+254\d{9}$/);
const MetadataSchema = metadataSchema;

export const paymentMethodCreateRequestSchema = z.object({
	customer_id: CustomerIdSchema,
	phone_number: PhoneNumberSchema,
	provider: PaymentProviderSchema.default(PaymentProviders.DARAJA),
	metadata: MetadataSchema.optional(),
});

export const paymentMethodRetrieveRequestSchema = z.object({
	id: PaymentMethodIdSchema,
});

export const paymentMethodUpdateRequestSchema = z
	.object({
		metadata: MetadataSchema.optional(),
	})
	.refine((data) => Object.values(data).some((val) => val !== undefined), {
		message: "At least one field must be provided",
	});

export const paymentMethodAttachRequestSchema = z.object({
	customer_id: CustomerIdSchema,
});

export const paymentMethodDetachRequestSchema = z.object({
	id: PaymentMethodIdSchema,
});

export const paymentMethodListRequestSchema = z
	.object({
		customer_id: CustomerIdSchema.optional(),
		provider: PaymentProviderSchema.optional(),
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: PaymentMethodIdSchema.optional(),
		ending_before: PaymentMethodIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const paymentMethodResponseSchema = z.object({
	id: PaymentMethodIdSchema,
	object: z.literal("payment_method"),
	customer_id: CustomerIdSchema.nullable(),
	phone_number: z.string(),
	provider: PaymentProviderSchema,
	is_default: z.boolean(),
	last_used_at: z.number().int().nullable(),
	deleted: z.boolean(),
	deleted_at: z.number().int().nullable(),
	metadata: MetadataSchema.nullable(),
	created_at: z.number().int(),
	updated_at: z.number().int().nullable(),
});

export const paymentMethodListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(paymentMethodResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export type PaymentMethodCreateRequest = z.infer<
	typeof paymentMethodCreateRequestSchema
>;
export type PaymentMethodRetrieveRequest = z.infer<
	typeof paymentMethodRetrieveRequestSchema
>;
export type PaymentMethodUpdateRequest = z.infer<
	typeof paymentMethodUpdateRequestSchema
>;
export type PaymentMethodAttachRequest = z.infer<
	typeof paymentMethodAttachRequestSchema
>;
export type PaymentMethodDetachRequest = z.infer<
	typeof paymentMethodDetachRequestSchema
>;
export type PaymentMethodListRequest = z.infer<
	typeof paymentMethodListRequestSchema
>;
export type PaymentMethodResponse = z.infer<typeof paymentMethodResponseSchema>;
export type PaymentMethodListResponse = z.infer<
	typeof paymentMethodListResponseSchema
>;
