import {
	AgentIdentityStatus,
	AgentOrderStatus,
	AgentQuoteStatus,
	CheckoutSessionMode,
} from "@senly/shared";
import * as z from "zod";

import { metadataSchema } from "@/core/utils/metadata";
import { publicIdSchema } from "@/core/utils/public-id";
import { queryBooleanSchema } from "@/core/utils/query-boolean";

import { MAX_CHECKOUT_SESSION_LINE_ITEMS } from "./checkout-session.schema";
import { publishedCurrencySchema } from "./published-currency";
import {
	PUBLISHED_PROVIDER,
	publishedProviderSchema,
} from "./published-provider";

const MetadataSchema = metadataSchema;
const ProviderSchema = publishedProviderSchema;
const AgentIdentityStatusSchema = z.enum(AgentIdentityStatus);
const AgentQuoteStatusSchema = z.enum(AgentQuoteStatus);
const AgentOrderStatusSchema = z.enum(AgentOrderStatus);
const CheckoutSessionModeSchema = z.enum(CheckoutSessionMode);
const RedirectPathSchema = z
	.string()
	.min(1)
	.regex(
		/^\/(?![/\\])[^\\\p{Cc}]*$/u,
		"Expected an app-relative path starting with '/'",
	);
const IntegerSchema = z.number().int();
const PositiveIntegerSchema = IntegerSchema.positive();
const TimestampSchema = IntegerSchema;
const PriceIdSchema = publicIdSchema("price");
const ProductIdSchema = publicIdSchema("prod");
const AgentIdentityIdSchema = publicIdSchema("agi");
const AgentAuthorizationPolicyIdSchema = publicIdSchema("agp");
const AgentQuoteIdSchema = publicIdSchema("agq");
const AgentOrderIdSchema = publicIdSchema("ago");
const AgentOrderApprovalIdSchema = publicIdSchema("aga");
const CustomerIdSchema = publicIdSchema("cus");
const PaymentMethodIdSchema = publicIdSchema("pm");
const CheckoutSessionIdSchema = publicIdSchema("cs");
const PaymentIntentIdSchema = publicIdSchema("pi");
const InvoiceIdSchema = publicIdSchema("in");
const CheckoutLinkConfigSchema = z.object({
	base_url: z.url(),
	path: z.string().min(1).optional(),
});

export const agentIdentityRetrieveRequestSchema = z.object({
	id: AgentIdentityIdSchema,
});

export const agentAuthorizationPolicyRetrieveRequestSchema = z.object({
	id: AgentAuthorizationPolicyIdSchema,
});

export const agentQuoteRetrieveRequestSchema = z.object({
	id: AgentQuoteIdSchema,
});

export const agentOrderRetrieveRequestSchema = z.object({
	id: AgentOrderIdSchema,
});

export const agentLineItemRequestSchema = z.object({
	price_id: PriceIdSchema,
	quantity: PositiveIntegerSchema.max(2_147_483_647),
});

export const agentLineItemSnapshotSchema = z.object({
	price_id: PriceIdSchema,
	product_id: ProductIdSchema,
	quantity: PositiveIntegerSchema,
	currency: publishedCurrencySchema,
	unit_amount: PositiveIntegerSchema,
	amount: PositiveIntegerSchema,
	tax_amount: IntegerSchema.min(0).default(0),
	product_name: z.string(),
	product_type: z.string(),
	price_type: z.string(),
});

export const agentIdentityCreateRequestSchema = z.object({
	name: z.string().min(1).max(255),
	external_id: z.string().min(1).max(255).optional(),
	metadata: MetadataSchema.optional(),
});

export const agentIdentityUpdateRequestSchema = z
	.object({
		name: z.string().min(1).max(255).optional(),
		external_id: z.string().min(1).max(255).nullable().optional(),
		status: AgentIdentityStatusSchema.optional(),
		metadata: MetadataSchema.optional(),
	})
	.refine((data) => Object.values(data).some((value) => value !== undefined), {
		message: "At least one field must be provided",
	});

export const agentIdentityResponseSchema = z.object({
	id: AgentIdentityIdSchema,
	object: z.literal("agent_identity"),
	name: z.string(),
	external_id: z.string().nullable(),
	status: AgentIdentityStatusSchema,
	metadata: MetadataSchema,
	created_at: TimestampSchema,
	updated_at: TimestampSchema,
});

export const agentIdentityListRequestSchema = z
	.object({
		status: AgentIdentityStatusSchema.optional().describe(
			"Filter by identity status",
		),
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: AgentIdentityIdSchema.optional(),
		ending_before: AgentIdentityIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const agentIdentityListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(agentIdentityResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export const agentAuthorizationPolicyLimitSchema = z.object({
	currency: publishedCurrencySchema,
	max_amount: PositiveIntegerSchema,
});

const uniqueCurrencyLimits = (
	limits: readonly { currency: string }[] | undefined,
): boolean => {
	if (!limits) return true;
	return new Set(limits.map((entry) => entry.currency)).size === limits.length;
};

export const agentAuthorizationPolicyCreateRequestSchema = z
	.object({
		agent_identity_id: AgentIdentityIdSchema,
		name: z.string().min(1).max(255),
		active: z.boolean().optional(),
		limits: z.array(agentAuthorizationPolicyLimitSchema).min(1),
		allowed_providers: z
			.array(ProviderSchema)
			.min(1)
			.default([PUBLISHED_PROVIDER]),
		required_approvals: PositiveIntegerSchema.max(10).default(1),
		approval_window_minutes: PositiveIntegerSchema.max(10_080).default(1440),
		metadata: MetadataSchema.optional(),
	})
	.refine((data) => uniqueCurrencyLimits(data.limits), {
		message: "Each currency may appear at most once in limits",
		path: ["limits"],
	});

export const agentAuthorizationPolicyUpdateRequestSchema = z
	.object({
		name: z.string().min(1).max(255).optional(),
		active: z.boolean().optional(),
		limits: z.array(agentAuthorizationPolicyLimitSchema).min(1).optional(),
		allowed_providers: z.array(ProviderSchema).min(1).optional(),
		required_approvals: PositiveIntegerSchema.max(10).optional(),
		approval_window_minutes: PositiveIntegerSchema.max(10_080).optional(),
		metadata: MetadataSchema.optional(),
	})
	.refine((data) => Object.values(data).some((value) => value !== undefined), {
		message: "At least one field must be provided",
	})
	.refine((data) => uniqueCurrencyLimits(data.limits), {
		message: "Each currency may appear at most once in limits",
		path: ["limits"],
	});

export const agentAuthorizationPolicyResponseSchema = z.object({
	id: AgentAuthorizationPolicyIdSchema,
	object: z.literal("agent_authorization_policy"),
	agent_identity_id: AgentIdentityIdSchema,
	name: z.string(),
	active: z.boolean(),
	limits: z.array(agentAuthorizationPolicyLimitSchema),
	allowed_providers: z.array(ProviderSchema),
	required_approvals: PositiveIntegerSchema.max(10),
	approval_window_minutes: PositiveIntegerSchema.max(10_080),
	metadata: MetadataSchema,
	created_at: TimestampSchema,
	updated_at: TimestampSchema,
});

export const agentAuthorizationPolicyListRequestSchema = z
	.object({
		agent_identity_id: AgentIdentityIdSchema.optional().describe(
			"Filter by agent identity",
		),
		active: queryBooleanSchema.optional().describe("Filter by active status"),
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: AgentAuthorizationPolicyIdSchema.optional(),
		ending_before: AgentAuthorizationPolicyIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const agentAuthorizationPolicyListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(agentAuthorizationPolicyResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export const agentQuoteCreateRequestSchema = z.object({
	agent_identity_id: AgentIdentityIdSchema,
	customer_id: CustomerIdSchema,
	authorization_policy_id: AgentAuthorizationPolicyIdSchema,
	currency: publishedCurrencySchema.optional(),
	provider: ProviderSchema.default(PUBLISHED_PROVIDER),
	line_items: z
		.array(agentLineItemRequestSchema)
		.min(1)
		.max(MAX_CHECKOUT_SESSION_LINE_ITEMS),
	expires_in_minutes: PositiveIntegerSchema.max(1440).default(30).optional(),
	metadata: MetadataSchema.optional(),
});

export const agentQuoteResponseSchema = z.object({
	id: AgentQuoteIdSchema,
	object: z.literal("agent_quote"),
	agent_identity_id: AgentIdentityIdSchema,
	authorization_policy_id: AgentAuthorizationPolicyIdSchema,
	customer_id: CustomerIdSchema,
	mode: CheckoutSessionModeSchema,
	provider: ProviderSchema,
	currency: publishedCurrencySchema,
	status: AgentQuoteStatusSchema,
	total_amount: IntegerSchema,
	approval_required: z.boolean(),
	line_items: z.array(agentLineItemSnapshotSchema),
	expires_at: TimestampSchema,
	accepted_at: TimestampSchema.nullable(),
	metadata: MetadataSchema,
	created_at: TimestampSchema,
	updated_at: TimestampSchema,
});

export const agentQuoteListRequestSchema = z
	.object({
		agent_identity_id: AgentIdentityIdSchema.optional().describe(
			"Filter by agent identity",
		),
		customer_id: CustomerIdSchema.optional().describe("Filter by customer"),
		status: AgentQuoteStatusSchema.optional().describe(
			"Filter by quote status",
		),
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: AgentQuoteIdSchema.optional(),
		ending_before: AgentQuoteIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const agentQuoteListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(agentQuoteResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export const agentOrderCreateRequestSchema = z.object({
	quote_id: AgentQuoteIdSchema,
	metadata: MetadataSchema.optional(),
});

export const agentOrderApproveRequestSchema = z.object({
	approved_by_type: z.literal("human"),
	approved_by_id: z.string().trim().toLowerCase().min(1).max(255),
	metadata: MetadataSchema.optional(),
});

export const agentOrderRejectRequestSchema = z.object({
	rejected_by_type: z.literal("human"),
	rejected_by_id: z.string().min(1).max(255),
	reason: z.string().trim().min(1).max(1000),
});
export const agentOrderCreateCheckoutSessionRequestSchema = z.object({
	success_url: RedirectPathSchema,
	cancel_url: RedirectPathSchema,
	payment_method_id: PaymentMethodIdSchema,
	checkout: CheckoutLinkConfigSchema.optional(),
});

export const agentOrderResponseSchema = z.object({
	id: AgentOrderIdSchema,
	object: z.literal("agent_order"),
	quote_id: AgentQuoteIdSchema,
	agent_identity_id: AgentIdentityIdSchema,
	authorization_policy_id: AgentAuthorizationPolicyIdSchema,
	customer_id: CustomerIdSchema,
	mode: CheckoutSessionModeSchema,
	provider: ProviderSchema,
	currency: publishedCurrencySchema,
	status: AgentOrderStatusSchema,
	total_amount: IntegerSchema,
	approval_required: z.boolean(),
	required_approvals: PositiveIntegerSchema.max(10),
	approval_count: IntegerSchema.min(0),
	approval_expires_at: TimestampSchema,
	line_items: z.array(agentLineItemSnapshotSchema),
	approved_at: TimestampSchema.nullable(),
	approved_by_type: z.literal("human").nullable(),
	approved_by_id: z.string().nullable(),
	rejected_at: TimestampSchema.nullable(),
	rejected_by_type: z.literal("human").nullable(),
	rejected_by_id: z.string().nullable(),
	rejection_reason: z.string().nullable(),
	checkout_session_id: CheckoutSessionIdSchema.nullable(),
	payment_intent_id: PaymentIntentIdSchema.nullable(),
	invoice_id: InvoiceIdSchema.nullable(),
	metadata: MetadataSchema,
	created_at: TimestampSchema,
	updated_at: TimestampSchema,
});

export const agentOrderListRequestSchema = z
	.object({
		agent_identity_id: AgentIdentityIdSchema.optional().describe(
			"Filter by agent identity",
		),
		customer_id: CustomerIdSchema.optional().describe("Filter by customer"),
		status: AgentOrderStatusSchema.optional().describe(
			"Filter by order status",
		),
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: AgentOrderIdSchema.optional(),
		ending_before: AgentOrderIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const agentOrderListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(agentOrderResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export const agentOrderApprovalResponseSchema = z.object({
	id: AgentOrderApprovalIdSchema,
	object: z.literal("agent_order_approval"),
	agent_order_id: AgentOrderIdSchema,
	approved_by_type: z.literal("human"),
	approved_by_id: z.string(),
	metadata: MetadataSchema,
	created_at: TimestampSchema,
});

export const agentOrderApprovalListRequestSchema = z
	.object({
		limit: z.coerce.number().int().positive().max(100).default(10),
		starting_after: AgentOrderApprovalIdSchema.optional(),
		ending_before: AgentOrderApprovalIdSchema.optional(),
	})
	.refine((data) => !(data.starting_after && data.ending_before), {
		message: "starting_after and ending_before are mutually exclusive",
	});

export const agentOrderApprovalListResponseSchema = z.object({
	object: z.literal("list"),
	data: z.array(agentOrderApprovalResponseSchema),
	has_more: z.boolean(),
	url: z.string(),
});

export type AgentIdentityCreateRequest = z.infer<
	typeof agentIdentityCreateRequestSchema
>;
export type AgentLineItemSnapshot = z.infer<typeof agentLineItemSnapshotSchema>;
export type AgentIdentityUpdateRequest = z.infer<
	typeof agentIdentityUpdateRequestSchema
>;
export type AgentIdentityResponse = z.infer<typeof agentIdentityResponseSchema>;
export type AgentIdentityListRequest = z.infer<
	typeof agentIdentityListRequestSchema
>;
export type AgentIdentityListResponse = z.infer<
	typeof agentIdentityListResponseSchema
>;
export type AgentAuthorizationPolicyCreateRequest = z.infer<
	typeof agentAuthorizationPolicyCreateRequestSchema
>;
export type AgentAuthorizationPolicyUpdateRequest = z.infer<
	typeof agentAuthorizationPolicyUpdateRequestSchema
>;
export type AgentAuthorizationPolicyResponse = z.infer<
	typeof agentAuthorizationPolicyResponseSchema
>;
export type AgentAuthorizationPolicyListRequest = z.infer<
	typeof agentAuthorizationPolicyListRequestSchema
>;
export type AgentAuthorizationPolicyListResponse = z.infer<
	typeof agentAuthorizationPolicyListResponseSchema
>;
export type AgentQuoteCreateRequest = z.infer<
	typeof agentQuoteCreateRequestSchema
>;
export type AgentQuoteResponse = z.infer<typeof agentQuoteResponseSchema>;
export type AgentQuoteListRequest = z.infer<typeof agentQuoteListRequestSchema>;
export type AgentQuoteListResponse = z.infer<
	typeof agentQuoteListResponseSchema
>;
export type AgentOrderCreateRequest = z.infer<
	typeof agentOrderCreateRequestSchema
>;
export type AgentOrderApproveRequest = z.infer<
	typeof agentOrderApproveRequestSchema
>;
export type AgentOrderRejectRequest = z.infer<
	typeof agentOrderRejectRequestSchema
>;
export type AgentOrderCreateCheckoutSessionRequest = z.infer<
	typeof agentOrderCreateCheckoutSessionRequestSchema
>;
export type AgentOrderResponse = z.infer<typeof agentOrderResponseSchema>;
export type AgentOrderListRequest = z.infer<typeof agentOrderListRequestSchema>;
export type AgentOrderListResponse = z.infer<
	typeof agentOrderListResponseSchema
>;
export type AgentOrderApprovalResponse = z.infer<
	typeof agentOrderApprovalResponseSchema
>;
export type AgentOrderApprovalListRequest = z.infer<
	typeof agentOrderApprovalListRequestSchema
>;
export type AgentOrderApprovalListResponse = z.infer<
	typeof agentOrderApprovalListResponseSchema
>;
