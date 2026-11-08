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

const BenefitFulfillmentProviderSchema = z.enum([
	"DISCORD",
	"GITHUB_REPOSITORY",
	"SLACK_CONNECT",
]);
const BenefitFulfillmentStatusSchema = z.enum([
	"PENDING",
	"DELIVERED",
	"FAILED",
]);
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
	size: z.number().int(),
	content_type: z.string().nullable(),
	checksum: z.string().nullable(),
	created_at: TimestampSchema,
	updated_at: TimestampSchema.nullable(),
});

export const benefitFileListSchema = z
	.object({
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: BenefitFileIdSchema.optional(),
		ending_before: BenefitFileIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const benefitFileListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(benefitFileResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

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
export type BenefitFileListRequest = z.infer<typeof benefitFileListSchema>;
export type BenefitFileListResponse = z.infer<
	typeof benefitFileListResponseSchema
>;
export type BenefitOauthLinkResponse = z.infer<
	typeof benefitOauthLinkResponseSchema
>;
export type BenefitOauthLinkPublicResponse = z.infer<
	typeof benefitOauthLinkPublicResponseSchema
>;
