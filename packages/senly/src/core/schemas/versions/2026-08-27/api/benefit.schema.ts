import * as z from "zod";
import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";

const MetadataSchema = metadataSchema;
const BenefitIdSchema = publicIdSchema("ben");
const BenefitGrantIdSchema = publicIdSchema("bgr");
const CustomerIdSchema = publicIdSchema("cus");
const SubscriptionIdSchema = publicIdSchema("sub");
const PaymentIntentIdSchema = publicIdSchema("pi");
const ProductIdSchema = publicIdSchema("prod");
const TimestampSchema = z.number().int();

const BenefitTypeSchema = z.enum([
	"CUSTOM",
	"CREDITS",
	"LICENSE_KEYS",
	"FEATURE_FLAG",
	"FILE_DOWNLOADS",
	"DISCORD",
	"GITHUB_REPOSITORY",
	"SLACK_CONNECT",
]);
const BenefitGrantStatusSchema = z.enum([
	"PENDING",
	"GRANTED",
	"REVOKED",
	"FAILED",
]);

// A URL/CLI-friendly slug: lowercase alphanumerics and hyphens.
const SlugSchema = z
	.string()
	.min(1)
	.max(255)
	.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
		message: "slug must be lowercase alphanumerics separated by single hyphens",
	});

// --- Per-type properties (validated with a discriminated union on create) ---

export const customBenefitPropertiesSchema = z
	.object({ note: z.string().max(1000).optional() })
	.strict();

export const creditsBenefitPropertiesSchema = z
	.object({
		meter_slug: z.string().min(1).max(255),
		units: z.number().int().positive(),
	})
	.strict();

export const licenseKeysBenefitPropertiesSchema = z
	.object({
		prefix: z
			.string()
			.min(1)
			.max(20)
			.regex(/^[A-Z0-9]+$/, {
				message: "prefix must be uppercase alphanumerics",
			})
			.optional(),
		limit_activations: z.number().int().positive().optional(),
		expires_days: z.number().int().positive().optional(),
	})
	.strict();

export const featureFlagBenefitPropertiesSchema = z
	.object({ flag: z.string().min(1).max(255) })
	.strict();

// File downloads carry no inline properties: the distributed files live in the
// benefit_files table, uploaded/managed through the dedicated file API. The
// properties object is intentionally empty (reserved for future options).
export const fileDownloadsBenefitPropertiesSchema = z.object({}).strict();

// Discord: which guild to invite the customer into, and an optional role to
// assign. Delivery (guild-member add + role) is handled by the opt-in discord
// plugin reacting to the grant lifecycle.
export const discordBenefitPropertiesSchema = z
	.object({
		guild_id: z.string().min(1).max(64),
		role_id: z.string().min(1).max(64).optional(),
	})
	.strict();

// GitHub repository access: the customer is invited as a collaborator on
// `owner/repository` with the given permission. Delivery (collaborator invite)
// is handled by the opt-in github plugin using the merchant's GitHub token; the
// customer's OAuth (read:user) only resolves their login.
export const githubRepositoryBenefitPropertiesSchema = z
	.object({
		owner: z.string().min(1).max(100),
		repository: z.string().min(1).max(100),
		permission: z
			.enum(["pull", "triage", "push", "maintain", "admin"])
			.optional(),
	})
	.strict();

// Slack Connect: the customer is invited (by the email Senly already holds) to
// a shared channel. No OAuth — delivery is handled by the opt-in slack plugin
// using the merchant's bot token via conversations.inviteShared.
export const slackConnectBenefitPropertiesSchema = z
	.object({
		channel_id: z.string().min(1).max(64),
	})
	.strict();

export const benefitPropertiesSchemas = {
	CUSTOM: customBenefitPropertiesSchema,
	CREDITS: creditsBenefitPropertiesSchema,
	LICENSE_KEYS: licenseKeysBenefitPropertiesSchema,
	FEATURE_FLAG: featureFlagBenefitPropertiesSchema,
	FILE_DOWNLOADS: fileDownloadsBenefitPropertiesSchema,
	DISCORD: discordBenefitPropertiesSchema,
	GITHUB_REPOSITORY: githubRepositoryBenefitPropertiesSchema,
	SLACK_CONNECT: slackConnectBenefitPropertiesSchema,
} as const;

export type BenefitTypeName = keyof typeof benefitPropertiesSchemas;

// The Zod schema that validates `properties` for a given benefit type. Used by
// the update route, where `type` is immutable and comes from the stored row
// rather than the request body (so a discriminated union cannot be used).
export const benefitPropertiesSchemaFor = (type: BenefitTypeName) =>
	benefitPropertiesSchemas[type];

// --- Requests ---

const NameSchema = z.string().min(1).max(255);
const DescriptionSchema = z.string().max(2000);

export const benefitCreateSchema = z.discriminatedUnion("type", [
	z.object({
		type: z.literal("CUSTOM"),
		name: NameSchema,
		slug: SlugSchema,
		description: DescriptionSchema.optional(),
		properties: customBenefitPropertiesSchema.default({}),
		metadata: MetadataSchema.optional(),
	}),
	z.object({
		type: z.literal("CREDITS"),
		name: NameSchema,
		slug: SlugSchema,
		description: DescriptionSchema.optional(),
		properties: creditsBenefitPropertiesSchema,
		metadata: MetadataSchema.optional(),
	}),
	z.object({
		type: z.literal("LICENSE_KEYS"),
		name: NameSchema,
		slug: SlugSchema,
		description: DescriptionSchema.optional(),
		properties: licenseKeysBenefitPropertiesSchema.default({}),
		metadata: MetadataSchema.optional(),
	}),
	z.object({
		type: z.literal("FEATURE_FLAG"),
		name: NameSchema,
		slug: SlugSchema,
		description: DescriptionSchema.optional(),
		properties: featureFlagBenefitPropertiesSchema,
		metadata: MetadataSchema.optional(),
	}),
	z.object({
		type: z.literal("FILE_DOWNLOADS"),
		name: NameSchema,
		slug: SlugSchema,
		description: DescriptionSchema.optional(),
		properties: fileDownloadsBenefitPropertiesSchema.default({}),
		metadata: MetadataSchema.optional(),
	}),
	z.object({
		type: z.literal("DISCORD"),
		name: NameSchema,
		slug: SlugSchema,
		description: DescriptionSchema.optional(),
		properties: discordBenefitPropertiesSchema,
		metadata: MetadataSchema.optional(),
	}),
	z.object({
		type: z.literal("GITHUB_REPOSITORY"),
		name: NameSchema,
		slug: SlugSchema,
		description: DescriptionSchema.optional(),
		properties: githubRepositoryBenefitPropertiesSchema,
		metadata: MetadataSchema.optional(),
	}),
	z.object({
		type: z.literal("SLACK_CONNECT"),
		name: NameSchema,
		slug: SlugSchema,
		description: DescriptionSchema.optional(),
		properties: slackConnectBenefitPropertiesSchema,
		metadata: MetadataSchema.optional(),
	}),
]);

// `properties` is validated per-type in the route against the stored benefit
// type; here it is only shape-checked as a JSON object.
export const benefitUpdateSchema = z
	.object({
		name: NameSchema.optional(),
		description: DescriptionSchema.nullable().optional(),
		properties: z.record(z.string(), z.unknown()).optional(),
		active: z.boolean().optional(),
		metadata: MetadataSchema.optional(),
		// Accepted only so the route can reject them with a clear immutability
		// error; `type` and `slug` can never be changed after creation.
		type: BenefitTypeSchema.optional(),
		slug: z.string().optional(),
	})
	.refine((data) => Object.keys(data).length > 0, {
		message: "At least one field must be provided",
	});

export const benefitListSchema = z
	.object({
		type: BenefitTypeSchema.optional(),
		active: z.coerce.boolean().optional(),
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: BenefitIdSchema.optional(),
		ending_before: BenefitIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const productBenefitAttachSchema = z.object({
	benefit_id: BenefitIdSchema,
});

// --- Responses ---

export const benefitResponseSchema = z.object({
	id: BenefitIdSchema,
	object: z.literal("benefit"),
	type: BenefitTypeSchema,
	name: z.string(),
	slug: z.string(),
	description: z.string().nullable(),
	properties: z.record(z.string(), z.unknown()),
	active: z.boolean(),
	metadata: MetadataSchema.nullable(),
	created_at: TimestampSchema,
	updated_at: TimestampSchema.nullable(),
});

export const benefitListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(benefitResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export const benefitGrantResponseSchema = z.object({
	id: BenefitGrantIdSchema,
	object: z.literal("benefit_grant"),
	benefit_id: BenefitIdSchema,
	customer_id: CustomerIdSchema,
	subscription_id: SubscriptionIdSchema.nullable(),
	payment_intent_id: PaymentIntentIdSchema.nullable(),
	status: BenefitGrantStatusSchema,
	granted_at: TimestampSchema.nullable(),
	revoked_at: TimestampSchema.nullable(),
	properties: z.record(z.string(), z.unknown()),
	error: z.string().nullable(),
	metadata: MetadataSchema.nullable(),
	created_at: TimestampSchema,
	updated_at: TimestampSchema.nullable(),
});

export const productBenefitResponseSchema = z.object({
	object: z.literal("product_benefit"),
	product_id: ProductIdSchema,
	benefit_id: BenefitIdSchema,
	benefit: benefitResponseSchema,
	created_at: TimestampSchema,
});

export const productBenefitListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(productBenefitResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export type BenefitCreateRequest = z.infer<typeof benefitCreateSchema>;
export type BenefitUpdateRequest = z.infer<typeof benefitUpdateSchema>;
export type BenefitListRequest = z.infer<typeof benefitListSchema>;
export type ProductBenefitAttachRequest = z.infer<
	typeof productBenefitAttachSchema
>;
export type BenefitResponse = z.infer<typeof benefitResponseSchema>;
export type BenefitListResponse = z.infer<typeof benefitListResponseSchema>;
export type BenefitGrantResponse = z.infer<typeof benefitGrantResponseSchema>;
export type ProductBenefitResponse = z.infer<
	typeof productBenefitResponseSchema
>;
export type ProductBenefitListResponse = z.infer<
	typeof productBenefitListResponseSchema
>;
