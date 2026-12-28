import type { Currency } from "@senly/shared";

import { addPrefix, stripPrefix, toUnix } from "@/core/db/utils";
import type {
	AgentAuthorizationPolicyResponse,
	AgentIdentityResponse,
	AgentLineItemSnapshot,
	AgentOrderApprovalResponse,
	AgentOrderResponse,
	AgentQuoteResponse,
} from "@/core/schemas";
import { parsePublishedCurrency } from "@/core/schemas/versions/2026-12-27/api/published-currency";
import type {
	DbAgentAuthorizationPolicy,
	DbAgentIdentity,
	DbAgentOrder,
	DbAgentOrderApproval,
	DbAgentQuote,
} from "@/core/types/db/schema/db";
import { type Metadata } from "@/core/utils/metadata";

export const agentIdentityResponse = (
	result: DbAgentIdentity,
): AgentIdentityResponse => ({
	id: addPrefix("agent_identities", result.id),
	object: "agent_identity",
	name: result.name,
	external_id: result.external_id,
	status: result.status,
	// SAFETY: agent_identities.metadata is validated by metadataSchema before write.
	metadata: result.metadata as Metadata,
	created_at: toUnix(result.created_at)!,
	updated_at: toUnix(result.updated_at)!,
});

export const agentAuthorizationPolicyResponse = (
	result: DbAgentAuthorizationPolicy,
	limits: ReadonlyArray<{ currency: Currency; max_amount: number }> = [],
): AgentAuthorizationPolicyResponse => ({
	id: addPrefix("agent_authorization_policies", result.id),
	object: "agent_authorization_policy",
	agent_identity_id: addPrefix("agent_identities", result.agent_identity_id),
	name: result.name,
	active: result.active,
	limits: limits.map((entry) => ({
		currency: parsePublishedCurrency(entry.currency),
		max_amount: entry.max_amount,
	})),
	// SAFETY: the 2026-11-26 policy request schemas only accept published provider ids.
	allowed_providers:
		result.allowed_providers as AgentAuthorizationPolicyResponse["allowed_providers"],
	required_approvals: result.required_approvals,
	approval_window_minutes: result.approval_window_minutes,
	// SAFETY: agent_authorization_policies.metadata is validated by metadataSchema before write.
	metadata: result.metadata as Metadata,
	created_at: toUnix(result.created_at)!,
	updated_at: toUnix(result.updated_at)!,
});

const agentLineItemResponse = (
	lineItem: AgentLineItemSnapshot,
): AgentLineItemSnapshot => ({
	...lineItem,
	price_id: addPrefix("prices", lineItem.price_id),
	product_id: addPrefix("products", lineItem.product_id),
	tax_amount: lineItem.tax_amount ?? 0,
});

export const agentLineItemStorage = (
	lineItem: AgentLineItemSnapshot,
): AgentLineItemSnapshot => ({
	...lineItem,
	price_id: stripPrefix(lineItem.price_id),
	product_id: stripPrefix(lineItem.product_id),
});

export const agentQuoteResponse = (
	result: DbAgentQuote,
): AgentQuoteResponse => {
	// SAFETY: agent_quotes.line_items is written only from validated AgentLineItemSnapshot entries.
	const lineItems = result.line_items as AgentLineItemSnapshot[];
	return {
		id: addPrefix("agent_quotes", result.id),
		object: "agent_quote",
		agent_identity_id: addPrefix("agent_identities", result.agent_identity_id),
		authorization_policy_id: addPrefix(
			"agent_authorization_policies",
			result.authorization_policy_id,
		),
		customer_id: addPrefix("customers", result.customer_id),
		mode: result.mode,
		provider: result.provider,
		currency: parsePublishedCurrency(result.currency),
		status: result.status,
		total_amount: result.total_amount,
		approval_required: result.approval_required,
		line_items: lineItems.map(agentLineItemResponse),
		expires_at: toUnix(result.expires_at)!,
		accepted_at: toUnix(result.accepted_at),
		// SAFETY: agent_quotes.metadata is validated by metadataSchema before write.
		metadata: result.metadata as Metadata,
		created_at: toUnix(result.created_at)!,
		updated_at: toUnix(result.updated_at)!,
	};
};

export const agentOrderResponse = (
	result: DbAgentOrder,
): AgentOrderResponse => {
	// SAFETY: agent_orders.line_items is copied from validated AgentLineItemSnapshot entries.
	const lineItems = result.line_items as AgentLineItemSnapshot[];
	return {
		id: addPrefix("agent_orders", result.id),
		object: "agent_order",
		quote_id: addPrefix("agent_quotes", result.quote_id),
		agent_identity_id: addPrefix("agent_identities", result.agent_identity_id),
		authorization_policy_id: addPrefix(
			"agent_authorization_policies",
			result.authorization_policy_id,
		),
		customer_id: addPrefix("customers", result.customer_id),
		mode: result.mode,
		provider: result.provider,
		currency: parsePublishedCurrency(result.currency),
		status: result.status,
		total_amount: result.total_amount,
		approval_required: result.approval_required,
		required_approvals: result.required_approvals,
		approval_count: result.approval_count,
		approval_expires_at: toUnix(result.approval_expires_at)!,
		line_items: lineItems.map(agentLineItemResponse),
		approved_at: toUnix(result.approved_at),
		approved_by_type: result.approved_by_type,
		approved_by_id: result.approved_by_id,
		rejected_at: toUnix(result.rejected_at),
		rejected_by_type: result.rejected_by_type,
		rejected_by_id: result.rejected_by_id,
		rejection_reason: result.rejection_reason,
		checkout_session_id: result.checkout_session_id
			? addPrefix("checkout_sessions", result.checkout_session_id)
			: null,
		payment_intent_id: result.payment_intent_id
			? addPrefix("payment_intents", result.payment_intent_id)
			: null,
		invoice_id: result.invoice_id
			? addPrefix("invoices", result.invoice_id)
			: null,
		// SAFETY: agent_orders.metadata is validated by metadataSchema before write.
		metadata: result.metadata as Metadata,
		created_at: toUnix(result.created_at)!,
		updated_at: toUnix(result.updated_at)!,
	};
};

export const agentOrderApprovalResponse = (
	result: DbAgentOrderApproval,
): AgentOrderApprovalResponse => ({
	id: addPrefix("agent_order_approvals", result.id),
	object: "agent_order_approval",
	agent_order_id: addPrefix("agent_orders", result.agent_order_id),
	approved_by_type: "human",
	approved_by_id: result.approved_by_id,
	// SAFETY: agent_order_approvals.metadata is validated by metadataSchema before write.
	metadata: result.metadata as Metadata,
	created_at: toUnix(result.created_at)!,
});
