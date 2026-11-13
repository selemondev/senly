import * as z from "zod";

import { publicIdSchema } from "@/core/utils/public-id";

const CustomerIdSchema = publicIdSchema("cus");
const BenefitPortalSessionIdSchema = publicIdSchema("bps");
const TimestampSchema = z.number().int();

const BENEFIT_PORTAL_SESSION_DEFAULT_TTL_SECONDS = 2_592_000;
const BENEFIT_PORTAL_SESSION_MIN_TTL_SECONDS = 300;
const BENEFIT_PORTAL_SESSION_MAX_TTL_SECONDS = 31_536_000;

export const benefitPortalSessionCreateRequestSchema = z.object({
	customer_id: CustomerIdSchema,
	expires_in: z
		.number()
		.int()
		.min(BENEFIT_PORTAL_SESSION_MIN_TTL_SECONDS)
		.max(BENEFIT_PORTAL_SESSION_MAX_TTL_SECONDS)
		.default(BENEFIT_PORTAL_SESSION_DEFAULT_TTL_SECONDS),
});

export const benefitPortalSessionRevokeRequestSchema = z.object({
	id: BenefitPortalSessionIdSchema,
});

export const benefitPortalSessionResponseSchema = z.object({
	id: BenefitPortalSessionIdSchema,
	object: z.literal("benefit_portal_session"),
	customer_id: CustomerIdSchema,
	expires_at: TimestampSchema,
	revoked_at: TimestampSchema.nullable(),
	created_at: TimestampSchema,
});

export const benefitPortalSessionCreateResponseSchema =
	benefitPortalSessionResponseSchema.extend({
		token: z.string(),
		url: z.string(),
	});

export type BenefitPortalSessionCreateRequest = z.infer<
	typeof benefitPortalSessionCreateRequestSchema
>;
export type BenefitPortalSessionResponse = z.infer<
	typeof benefitPortalSessionResponseSchema
>;
