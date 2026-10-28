import * as z from "zod";

import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";

const MetadataSchema = metadataSchema;
const BenefitFulfillmentIdSchema = publicIdSchema("bfl");
const BenefitFileIdSchema = publicIdSchema("bfi");
const BenefitOauthLinkIdSchema = publicIdSchema("bol");
const BenefitIdSchema = publicIdSchema("ben");
const BenefitGrantIdSchema = publicIdSchema("bgr");
const CustomerIdSchema = publicIdSchema("cus");
const TimestampSchema = z.number().int();

// Mirrors the `benefit_fulfillment_provider` DB enum.
const BenefitFulfillmentProviderSchema = z.enum([
	"DISCORD",
	"GITHUB_REPOSITORY",
	"SLACK_CONNECT",
]);
// Mirrors the `benefit_fulfillment_status` DB enum and `BenefitFulfillmentStatus`.
const BenefitFulfillmentStatusSchema = z.enum([
	"PENDING",
	"DELIVERED",
	"FAILED",
]);
// Slack uses email, not OAuth; mirrors the `benefit_oauth_provider` DB enum.
const BenefitOauthProviderSchema = z.enum(["DISCORD", "GITHUB_REPOSITORY"]);

export const benefitFileRetrieveRequestSchema = z.object({
	id: BenefitIdSchema,
	fileId: BenefitFileIdSchema,
});

export const benefitPortalFileRequestSchema = z.object({
	token: z.string(),
	fileId: BenefitFileIdSchema,
});

export const benefitFulfillmentResponseSchema = z.object({
	id: BenefitFulfillmentIdSchema,
	object: z.literal("benefit_fulfillment"),
	benefit_grant_id: BenefitGrantIdSchema,
	provider: BenefitFulfillmentProviderSchema,
	status: BenefitFulfillmentStatusSchema,
	external_ref: z.string().nullable(),
	attempts: z.number().int(),
	last_error: z.string().nullable(),
	delivered_at: TimestampSchema.nullable(),
	metadata: MetadataSchema.nullable(),
	created_at: TimestampSchema,
	updated_at: TimestampSchema.nullable(),
});

export const benefitFileResponseSchema = z.object({
	id: BenefitFileIdSchema,
	object: z.literal("benefit_file"),
	benefit_id: BenefitIdSchema,
	storage_key: z.string(),
	filename: z.string(),
	// The BIGINT column is read with drizzle `mode: "number"`, so it is already a JS number.
	size: z.number().int(),
	content_type: z.string().nullable(),
	checksum: z.string().nullable(),
	created_at: TimestampSchema,
	updated_at: TimestampSchema.nullable(),
});

// Internal only: it carries OAuth tokens. Use `benefitOauthLinkPublicResponseSchema` for anything customer-facing.
export const benefitOauthLinkResponseSchema = z.object({
	id: BenefitOauthLinkIdSchema,
	object: z.literal("benefit_oauth_link"),
	customer_id: CustomerIdSchema,
	provider: BenefitOauthProviderSchema,
	external_id: z.string(),
	external_username: z.string().nullable(),
	access_token: z.string().nullable(),
	refresh_token: z.string().nullable(),
	scopes: z.string().nullable(),
	expires_at: TimestampSchema.nullable(),
	metadata: MetadataSchema.nullable(),
	created_at: TimestampSchema,
	updated_at: TimestampSchema.nullable(),
});

// Tokens are excluded so the portal can show the linked identity without leaking OAuth secrets.
export const benefitOauthLinkPublicResponseSchema = z.object({
	id: BenefitOauthLinkIdSchema,
	object: z.literal("benefit_oauth_link"),
	customer_id: CustomerIdSchema,
	provider: BenefitOauthProviderSchema,
	external_id: z.string(),
	external_username: z.string().nullable(),
	expires_at: TimestampSchema.nullable(),
	created_at: TimestampSchema,
	updated_at: TimestampSchema.nullable(),
});

export type BenefitFulfillmentProvider = z.infer<
	typeof BenefitFulfillmentProviderSchema
>;
export type BenefitOauthProvider = z.infer<typeof BenefitOauthProviderSchema>;
export type BenefitFulfillmentResponse = z.infer<
	typeof benefitFulfillmentResponseSchema
>;
export type BenefitFileResponse = z.infer<typeof benefitFileResponseSchema>;
export type BenefitOauthLinkResponse = z.infer<
	typeof benefitOauthLinkResponseSchema
>;
export type BenefitOauthLinkPublicResponse = z.infer<
	typeof benefitOauthLinkPublicResponseSchema
>;
