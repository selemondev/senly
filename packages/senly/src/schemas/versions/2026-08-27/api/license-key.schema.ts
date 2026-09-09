import * as z from "zod";

import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";

const MetadataSchema = metadataSchema;
const LicenseKeyIdSchema = publicIdSchema("lk");
const LicenseKeyActivationIdSchema = publicIdSchema("lka");
const BenefitGrantIdSchema = publicIdSchema("bgr");
const CustomerIdSchema = publicIdSchema("cus");
const TimestampSchema = z.number().int();

const LicenseKeyStatusSchema = z.enum(["GRANTED", "REVOKED", "DISABLED"]);

export const licenseKeyValidateSchema = z.object({
	key: z.string().min(1).max(255),
	activation_label: z.string().min(1).max(255).optional(),
	// Amount to add to the key's consumed usage as part of this validation.
	// 0 (default) validates without consuming usage.
	increment_usage: z.number().int().min(0).default(0),
});

// Merchant management update. At least one field must be supplied. `null`
// clears a nullable limit / expiry; positive integers set it (mirrors the DB
// check constraints: limit_activations / limit_usage are null or > 0).
export const licenseKeyUpdateSchema = z
	.object({
		status: LicenseKeyStatusSchema.optional(),
		limit_activations: z.number().int().positive().nullable().optional(),
		limit_usage: z.number().int().positive().nullable().optional(),
		expires_at: TimestampSchema.nullable().optional(),
	})
	.refine(
		(data) =>
			data.status !== undefined ||
			data.limit_activations !== undefined ||
			data.limit_usage !== undefined ||
			data.expires_at !== undefined,
		{ message: "At least one field must be provided" },
	);

export const licenseKeyListSchema = z
	.object({
		customer_id: CustomerIdSchema.optional(),
		status: LicenseKeyStatusSchema.optional(),
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: LicenseKeyIdSchema.optional(),
		ending_before: LicenseKeyIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const licenseKeyActivationResponseSchema = z.object({
	id: LicenseKeyActivationIdSchema,
	object: z.literal("license_key_activation"),
	license_key_id: LicenseKeyIdSchema,
	label: z.string(),
	created_at: TimestampSchema,
});

export const licenseKeyResponseSchema = z.object({
	id: LicenseKeyIdSchema,
	object: z.literal("license_key"),
	benefit_grant_id: BenefitGrantIdSchema,
	customer_id: CustomerIdSchema,
	// `key` is the full secret; only ever returned to the workspace owner via
	// management endpoints, never on the public validate response.
	key: z.string(),
	display_key: z.string(),
	status: LicenseKeyStatusSchema,
	limit_activations: z.number().int().nullable(),
	usage: z.number().int(),
	limit_usage: z.number().int().nullable(),
	validations: z.number().int(),
	last_validated_at: TimestampSchema.nullable(),
	expires_at: TimestampSchema.nullable(),
	metadata: MetadataSchema.nullable(),
	created_at: TimestampSchema,
	updated_at: TimestampSchema.nullable(),
});

export const licenseKeyListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(licenseKeyResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

// The public validate response never leaks the full key. On success it echoes
// the display key and activation; on failure it returns a structured code.
export const licenseKeyValidateResponseSchema = z.object({
	object: z.literal("license_key_validation"),
	valid: z.boolean(),
	code: z
		.enum([
			"VALID",
			"LICENSE_KEY_INVALID",
			"LICENSE_KEY_REVOKED",
			"LICENSE_KEY_DISABLED",
			"LICENSE_KEY_EXPIRED",
			"LICENSE_KEY_USAGE_LIMIT",
		])
		.optional(),
	license_key: z
		.object({
			id: LicenseKeyIdSchema,
			display_key: z.string(),
			status: LicenseKeyStatusSchema,
			usage: z.number().int(),
			limit_usage: z.number().int().nullable(),
			limit_activations: z.number().int().nullable(),
			expires_at: TimestampSchema.nullable(),
		})
		.nullable(),
	activation: licenseKeyActivationResponseSchema.nullable(),
});

// A key's activations (management). Excludes soft-deleted activations.
export const licenseKeyActivationListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(licenseKeyActivationResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export type LicenseKeyValidateRequest = z.infer<
	typeof licenseKeyValidateSchema
>;
export type LicenseKeyListRequest = z.infer<typeof licenseKeyListSchema>;
export type LicenseKeyUpdateRequest = z.infer<typeof licenseKeyUpdateSchema>;
export type LicenseKeyResponse = z.infer<typeof licenseKeyResponseSchema>;
export type LicenseKeyActivationListResponse = z.infer<
	typeof licenseKeyActivationListResponseSchema
>;
export type LicenseKeyListResponse = z.infer<
	typeof licenseKeyListResponseSchema
>;
export type LicenseKeyActivationResponse = z.infer<
	typeof licenseKeyActivationResponseSchema
>;
export type LicenseKeyValidateResponse = z.infer<
	typeof licenseKeyValidateResponseSchema
>;
