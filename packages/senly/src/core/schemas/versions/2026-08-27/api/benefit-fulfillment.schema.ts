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

// Provider that actually delivers the benefit. Mirrors the
// `benefit_fulfillment_provider` DB enum.
const BenefitFulfillmentProviderSchema = z.enum([
	"DISCORD",
	"GITHUB_REPOSITORY",
	"SLACK_CONNECT",
]);
// Delivery lifecycle. Mirrors the `benefit_fulfillment_status` DB enum and the
// `BenefitFulfillmentStatus` shared enum.
const BenefitFulfillmentStatusSchema = z.enum([
	"PENDING",
	"DELIVERED",
	"FAILED",
]);
// OAuth-backed identity providers only (Slack uses email, no OAuth). Mirrors
// the `benefit_oauth_provider` DB enum.
const BenefitOauthProviderSchema = z.enum(["DISCORD", "GITHUB_REPOSITORY"]);

// --- Benefit fulfillment (delivery state for external benefit types) ---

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

// --- Benefit file (a downloadable artifact attached to a benefit) ---

export const benefitFileResponseSchema = z.object({
	id: BenefitFileIdSchema,
	object: z.literal("benefit_file"),
	benefit_id: BenefitIdSchema,
	storage_key: z.string(),
	filename: z.string(),
	// `size` is a BIGINT column read with drizzle `mode: "number"`, so it comes
	// back as a JS number and is returned as-is (no string coercion needed).
	size: z.number().int(),
	content_type: z.string().nullable(),
	checksum: z.string().nullable(),
	created_at: TimestampSchema,
	updated_at: TimestampSchema.nullable(),
});

// --- Benefit OAuth link (a customer's linked Discord/GitHub identity) ---

// INTERNAL ONLY. This shape carries `access_token`/`refresh_token` and is used
// solely by the OAuth broker + fulfillment plugins server-side. NEVER return it
// on any customer- or API-facing response — use
// `benefitOauthLinkPublicResponseSchema` for anything the portal/customer sees.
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

// Portal-safe projection: identity only, tokens deliberately excluded so a
// customer-facing surface can show "linked as @username" without ever leaking
// the OAuth secrets.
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
