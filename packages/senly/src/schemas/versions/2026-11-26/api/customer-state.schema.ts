import type { CustomerState } from "@senly/shared";
import * as z from "zod";

import { jsonValueSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";

const CustomerIdSchema = publicIdSchema("cus");
const BenefitIdSchema = publicIdSchema("ben");
const BenefitGrantIdSchema = publicIdSchema("bgr");
const BenefitFileIdSchema = publicIdSchema("bfi");
const LicenseKeyIdSchema = publicIdSchema("lk");
const SubscriptionIdSchema = publicIdSchema("sub");
const PaymentIntentIdSchema = publicIdSchema("pi");
const EntitlementOverrideIdSchema = publicIdSchema("eov");
const UsageAlertIdSchema = publicIdSchema("ua");
const MeterIdSchema = publicIdSchema("mtr");
const SubscriptionItemIdSchema = publicIdSchema("si");
const TimestampSchema = z.number().int();

const customerStateGrantSchema = z.object({
	id: BenefitGrantIdSchema,
	granted_at: TimestampSchema,
	properties: z.record(z.string(), jsonValueSchema),
	source: z.discriminatedUnion("kind", [
		z.object({
			kind: z.literal("subscription"),
			subscription_id: SubscriptionIdSchema,
			status: z.enum(["ACTIVE", "TRIALING", "PAST_DUE"]),
			current_period_end: TimestampSchema,
			cancel_at_period_end: z.boolean(),
		}),
		z.object({
			kind: z.literal("payment"),
			payment_intent_id: PaymentIntentIdSchema,
		}),
		z.object({
			kind: z.literal("manual"),
			expires_at: TimestampSchema.nullable(),
		}),
	]),
});

const baseFields = {
	benefit_id: BenefitIdSchema,
	slug: z.string(),
	name: z.string(),
	grants: z.array(customerStateGrantSchema),
};

const customerStateBenefitSchema = z.discriminatedUnion("type", [
	z.object({ ...baseFields, type: z.literal("CUSTOM") }),
	z.object({
		...baseFields,
		type: z.literal("FEATURE_FLAG"),
		flag: z.string(),
	}),
	z.object({
		...baseFields,
		type: z.literal("CREDITS"),
		meter_slug: z.string(),
		units: z.number().int(),
		available: z.number().int(),
		credits: z.array(
			z.object({
				grant_id: BenefitGrantIdSchema,
				remaining: z.number().int(),
				expires_at: TimestampSchema.nullable(),
			}),
		),
	}),
	z.object({
		...baseFields,
		type: z.literal("LICENSE_KEYS"),
		license_keys: z.array(
			z.object({
				id: LicenseKeyIdSchema,
				grant_id: BenefitGrantIdSchema,
				display_key: z.string(),
				status: z.enum(["GRANTED", "REVOKED", "DISABLED"]),
				expires_at: TimestampSchema.nullable(),
			}),
		),
	}),
	z.object({
		...baseFields,
		type: z.literal("FILE_DOWNLOADS"),
		files: z.array(
			z.object({
				id: BenefitFileIdSchema,
				filename: z.string(),
				size: z.number().int(),
			}),
		),
	}),
	z.object({
		...baseFields,
		type: z.enum(["DISCORD", "GITHUB_REPOSITORY", "SLACK_CONNECT"]),
		fulfillments: z.array(
			z.object({
				grant_id: BenefitGrantIdSchema,
				status: z.enum([
					"PENDING",
					"DELIVERED",
					"FAILED",
					"REVOCATION_REQUIRED",
				]),
				linked: z.boolean(),
			}),
		),
	}),
	z.object({
		...baseFields,
		type: z.literal("LIMIT"),
		key: z.string(),
		limit: z.number().int(),
	}),
]);

const customerStateLimitSchema = z.object({
	key: z.string(),
	limit: z.number().int(),
	used: z.number().int().min(0),
	remaining: z.number().int(),
	source: z.discriminatedUnion("kind", [
		z.object({ kind: z.literal("benefit"), benefit_id: BenefitIdSchema }),
		z.object({
			kind: z.literal("override"),
			subscription_id: SubscriptionIdSchema,
			override_id: EntitlementOverrideIdSchema,
		}),
	]),
});

const customerStateUsageLimitSchema = z.object({
	usage_alert_id: UsageAlertIdSchema,
	meter_id: MeterIdSchema.nullable(),
	meter_slug: z.string().nullable(),
	subscription_item_id: SubscriptionItemIdSchema.nullable(),
	limit: z.number().int(),
	usage: z.number().int(),
	period_start: TimestampSchema,
	blocked: z.boolean(),
});

export const customerStateSchema = z.object({
	object: z.literal("customer_state"),
	customer_id: CustomerIdSchema,
	version: z.number().int(),
	generated_at: TimestampSchema,
	benefits: z.array(customerStateBenefitSchema),
	limits: z.array(customerStateLimitSchema),
	usage_limits: z.array(customerStateUsageLimitSchema),
}) satisfies z.ZodType<CustomerState>;
