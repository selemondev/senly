import * as z from "zod";

import * as previous from "../../2026-11-26/api/agent-commerce.schema";
import { publishedCurrencySchema } from "./published-currency";

export const agentLineItemSnapshotSchema =
	previous.agentLineItemSnapshotSchema.extend({
		currency: publishedCurrencySchema,
	});

export const agentAuthorizationPolicyLimitSchema =
	previous.agentAuthorizationPolicyLimitSchema.extend({
		currency: publishedCurrencySchema,
	});

const uniqueCurrencyLimits = (
	limits: readonly { currency: string }[] | undefined,
): boolean => {
	if (!limits) return true;
	return new Set(limits.map((entry) => entry.currency)).size === limits.length;
};

export const agentAuthorizationPolicyCreateRequestSchema = z
	.object({
		...previous.agentAuthorizationPolicyCreateRequestSchema.shape,
		allowed_providers:
			previous.agentAuthorizationPolicyCreateRequestSchema.shape.allowed_providers
				.removeDefault()
				.optional(),
		limits: z.array(agentAuthorizationPolicyLimitSchema).min(1),
	})
	.refine((data) => uniqueCurrencyLimits(data.limits), {
		message: "Each currency may appear at most once in limits",
		path: ["limits"],
	});

export const agentAuthorizationPolicyUpdateRequestSchema = z
	.object({
		...previous.agentAuthorizationPolicyUpdateRequestSchema.shape,
		limits: z.array(agentAuthorizationPolicyLimitSchema).min(1).optional(),
	})
	.refine((data) => Object.values(data).some((value) => value !== undefined), {
		message: "At least one field must be provided",
	})
	.refine((data) => uniqueCurrencyLimits(data.limits), {
		message: "Each currency may appear at most once in limits",
		path: ["limits"],
	});

export const agentAuthorizationPolicyResponseSchema =
	previous.agentAuthorizationPolicyResponseSchema.extend({
		limits: z.array(agentAuthorizationPolicyLimitSchema),
	});

export const agentAuthorizationPolicyListResponseSchema =
	previous.agentAuthorizationPolicyListResponseSchema.extend({
		data: z.array(agentAuthorizationPolicyResponseSchema),
	});

export const agentQuoteCreateRequestSchema =
	previous.agentQuoteCreateRequestSchema.extend({
		provider: previous.agentQuoteCreateRequestSchema.shape.provider
			.removeDefault()
			.optional(),
		currency: publishedCurrencySchema.optional(),
	});

export const agentQuoteResponseSchema =
	previous.agentQuoteResponseSchema.extend({
		currency: publishedCurrencySchema,
		line_items: z.array(agentLineItemSnapshotSchema),
	});

export const agentQuoteListResponseSchema =
	previous.agentQuoteListResponseSchema.extend({
		data: z.array(agentQuoteResponseSchema),
	});

export const agentOrderResponseSchema =
	previous.agentOrderResponseSchema.extend({
		currency: publishedCurrencySchema,
		line_items: z.array(agentLineItemSnapshotSchema),
	});

export const agentOrderListResponseSchema =
	previous.agentOrderListResponseSchema.extend({
		data: z.array(agentOrderResponseSchema),
	});

export type AgentLineItemSnapshot = z.infer<typeof agentLineItemSnapshotSchema>;

export type AgentAuthorizationPolicyCreateRequest = z.infer<
	typeof agentAuthorizationPolicyCreateRequestSchema
>;

export type AgentAuthorizationPolicyUpdateRequest = z.infer<
	typeof agentAuthorizationPolicyUpdateRequestSchema
>;

export type AgentAuthorizationPolicyResponse = z.infer<
	typeof agentAuthorizationPolicyResponseSchema
>;

export type AgentAuthorizationPolicyListResponse = z.infer<
	typeof agentAuthorizationPolicyListResponseSchema
>;

export type AgentQuoteCreateRequest = z.infer<
	typeof agentQuoteCreateRequestSchema
>;

export type AgentQuoteResponse = z.infer<typeof agentQuoteResponseSchema>;

export type AgentQuoteListResponse = z.infer<
	typeof agentQuoteListResponseSchema
>;

export type AgentOrderResponse = z.infer<typeof agentOrderResponseSchema>;

export type AgentOrderListResponse = z.infer<
	typeof agentOrderListResponseSchema
>;
