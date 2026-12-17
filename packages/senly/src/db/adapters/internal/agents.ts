import { AgentQuoteStatus, type Currency, parseCurrency } from "@senly/shared";

import { runWithTransaction } from "@/core/context";
import { now } from "@/core/context/clock";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { createTimestampPair } from "@/core/db/adapters/internal/adapter-shared";
import {
	AGENT_QUOTE_ACCEPT_SOURCES,
	AGENT_QUOTE_CANCEL_SOURCES,
	AGENT_QUOTE_EXPIRE_SOURCES,
} from "@/core/db/adapters/internal/adapter-statuses";
import {
	agentAuthorizationPolicyResponse,
	agentIdentityResponse,
	agentLineItemStorage,
	agentOrderApprovalResponse,
	agentOrderResponse,
	agentQuoteResponse,
} from "@/core/db/adapters/internal/responses/agents";
import { stripPrefix } from "@/core/db/utils";
import type {
	AgentIdentityCreateRequest,
	AgentOrderApprovalListResponse,
} from "@/core/schemas";
import type { AdapterList, InternalAdapter } from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import type { DbAgentOrder } from "@/core/types/db/schema/db";

type AgentsMethodKeys =
	| "createAgentIdentity"
	| "findAgentIdentityById"
	| "updateAgentIdentity"
	| "listAgentIdentities"
	| "createAgentAuthorizationPolicy"
	| "findAgentAuthorizationPolicyById"
	| "findAgentAuthorizationPolicyLimits"
	| "updateAgentAuthorizationPolicy"
	| "listAgentAuthorizationPolicies"
	| "createAgentQuote"
	| "findAgentQuoteById"
	| "acceptOpenAgentQuote"
	| "expireOpenAgentQuote"
	| "cancelOpenAgentQuote"
	| "listAgentQuotes"
	| "createAgentOrder"
	| "findAgentOrderById"
	| "findAgentOrderByQuoteId"
	| "updateAgentOrder"
	| "updateAgentOrderIfStatus"
	| "findAgentOrdersPastApprovalDeadline"
	| "listAgentOrders"
	| "createAgentOrderApproval"
	| "findAgentOrderApprovalByApprover"
	| "countAgentOrderApprovals"
	| "listAgentOrderApprovals";

export const createAgentsMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, AgentsMethodKeys> => {
	const {
		adapter,
		afterSweepCursor,
		count,
		create,
		cursorPage,
		findMany,
		findOne,
		removeMany,
		update,
	} = ctx;

	const loadPolicyLimitsById = async (
		policyIds: readonly string[],
	): Promise<
		Map<string, Array<{ currency: Currency; max_amount: number }>>
	> => {
		const unique = [...new Set(policyIds)];
		if (unique.length === 0) return new Map();
		const rows = await findMany(
			"agent_authorization_policy_limits",
			[{ field: "policy_id", operator: "in", value: unique }],
			{ sortBy: { field: "currency", direction: "asc" } },
		);
		const map = new Map<
			string,
			Array<{ currency: Currency; max_amount: number }>
		>();
		for (const row of rows) {
			const list = map.get(row.policy_id) ?? [];
			list.push({
				currency: parseCurrency(row.currency),
				max_amount: Number(row.max_amount),
			});
			map.set(row.policy_id, list);
		}
		return map;
	};

	return {
		createAgentIdentity: async (identity: AgentIdentityCreateRequest) => {
			const timestamps = createTimestampPair();
			const result = await create("agent_identities", {
				name: identity.name,
				external_id: identity.external_id,
				metadata: identity.metadata ?? {},
				...timestamps,
			});
			return agentIdentityResponse(result);
		},

		findAgentIdentityById: async (agentIdentityId: string) => {
			const result = await findOne("agent_identities", [
				{ field: "id", value: agentIdentityId },
			]);
			if (!result) return null;
			return agentIdentityResponse(result);
		},

		updateAgentIdentity: async (agentIdentityId, data) => {
			const updateData = { ...data };
			if (data.external_id === null) {
				updateData.external_id = null;
			}
			const result = await update(
				"agent_identities",
				[{ field: "id", value: agentIdentityId }],
				updateData,
			);
			if (!result)
				throw new Error(`Agent identity ${agentIdentityId} not found`);
			return agentIdentityResponse(result);
		},

		listAgentIdentities: async (
			limit,
			starting_after,
			ending_before,
			where,
		) => {
			const filters: Where[] = [];
			if (where?.status) filters.push({ field: "status", value: where.status });
			const { rows: results, hasMore } = await cursorPage(
				"agent_identities",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
				},
			);

			return {
				object: "list" as const,
				data: results.map(agentIdentityResponse),
				has_more: hasMore,
			};
		},

		createAgentAuthorizationPolicy: async (policy) =>
			runWithTransaction(adapter, async () => {
				const timestamps = createTimestampPair();
				const sortedLimits = [...policy.limits].sort((a, b) =>
					a.currency.localeCompare(b.currency),
				);
				const result = await create("agent_authorization_policies", {
					agent_identity_id: stripPrefix(policy.agent_identity_id),
					name: policy.name,
					active: policy.active ?? true,
					allowed_providers: policy.allowed_providers ?? ["DARAJA"],
					required_approvals: policy.required_approvals ?? 1,
					approval_window_minutes: policy.approval_window_minutes ?? 1440,
					metadata: policy.metadata ?? {},
					...timestamps,
				});
				for (const limit of sortedLimits) {
					await create("agent_authorization_policy_limits", {
						policy_id: result.id,
						currency: limit.currency,
						max_amount: limit.max_amount,
						...timestamps,
					});
				}
				return agentAuthorizationPolicyResponse(result, sortedLimits);
			}),

		findAgentAuthorizationPolicyById: async (policyId) => {
			const result = await findOne("agent_authorization_policies", [
				{ field: "id", value: policyId },
			]);
			if (!result) return null;
			const limits = await loadPolicyLimitsById([result.id]);
			return agentAuthorizationPolicyResponse(
				result,
				limits.get(result.id) ?? [],
			);
		},

		findAgentAuthorizationPolicyLimits: async (policyId) => {
			const rows = await findMany(
				"agent_authorization_policy_limits",
				[{ field: "policy_id", value: policyId }],
				{ sortBy: { field: "currency", direction: "asc" } },
			);
			return rows.map((row) => ({
				currency: parseCurrency(row.currency),
				max_amount: Number(row.max_amount),
			}));
		},

		updateAgentAuthorizationPolicy: async (policyId, data) =>
			runWithTransaction(adapter, async () => {
				const { limits, ...rest } = data;
				const sortedLimits = limits
					? [...limits].sort((a, b) => a.currency.localeCompare(b.currency))
					: undefined;
				const result = await update(
					"agent_authorization_policies",
					[{ field: "id", value: policyId }],
					rest,
				);
				if (!result)
					throw new Error(`Agent authorization policy ${policyId} not found`);
				if (sortedLimits) {
					await removeMany("agent_authorization_policy_limits", [
						{ field: "policy_id", value: result.id },
					]);
					const timestamps = createTimestampPair();
					for (const limit of sortedLimits) {
						await create("agent_authorization_policy_limits", {
							policy_id: result.id,
							currency: limit.currency,
							max_amount: limit.max_amount,
							...timestamps,
						});
					}
				}
				const currentLimits =
					sortedLimits ??
					(await loadPolicyLimitsById([result.id])).get(result.id) ??
					[];
				return agentAuthorizationPolicyResponse(result, currentLimits);
			}),

		listAgentAuthorizationPolicies: async (
			limit,
			starting_after,
			ending_before,
			where,
		) => {
			const filters: Where[] = [];
			if (where?.agent_identity_id) {
				filters.push({
					field: "agent_identity_id",
					value: where.agent_identity_id,
				});
			}
			if (where?.active !== undefined) {
				filters.push({ field: "active", value: where.active });
			}
			const { rows: results, hasMore } = await cursorPage(
				"agent_authorization_policies",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
				},
			);
			const limitsByPolicy = await loadPolicyLimitsById(
				results.map((policy) => policy.id),
			);

			return {
				object: "list" as const,
				data: results.map((policy) =>
					agentAuthorizationPolicyResponse(
						policy,
						limitsByPolicy.get(policy.id) ?? [],
					),
				),
				has_more: hasMore,
			};
		},

		createAgentQuote: async (quote) => {
			const timestamps = createTimestampPair();
			const result = await create("agent_quotes", {
				agent_identity_id: quote.agent_identity_id,
				authorization_policy_id: quote.authorization_policy_id,
				customer_id: quote.customer_id,
				mode: quote.mode,
				currency: quote.currency,
				provider: quote.provider,
				status: AgentQuoteStatus.OPEN,
				total_amount: quote.total_amount,
				approval_required: quote.approval_required,
				line_items: quote.line_items.map(agentLineItemStorage),
				expires_at: new Date(quote.expires_at * 1000),
				metadata: quote.metadata ?? {},
				...timestamps,
			});
			return agentQuoteResponse(result);
		},

		findAgentQuoteById: async (quoteId) => {
			const result = await findOne("agent_quotes", [
				{ field: "id", value: quoteId },
			]);
			if (!result) return null;
			return agentQuoteResponse(result);
		},

		acceptOpenAgentQuote: async (quoteId) => {
			const acceptedAt = now();
			const result = await update(
				"agent_quotes",
				[
					{ field: "id", value: quoteId },
					{
						field: "status",
						value: AGENT_QUOTE_ACCEPT_SOURCES,
						operator: "in",
					},
					{ field: "expires_at", value: acceptedAt, operator: "gt" },
				],
				{
					status: AgentQuoteStatus.ACCEPTED,
					accepted_at: acceptedAt,
				},
			);
			if (!result) return null;
			return agentQuoteResponse(result);
		},

		expireOpenAgentQuote: async (quoteId) => {
			const result = await update(
				"agent_quotes",
				[
					{ field: "id", value: quoteId },
					{
						field: "status",
						value: AGENT_QUOTE_EXPIRE_SOURCES,
						operator: "in",
					},
				],
				{
					status: AgentQuoteStatus.EXPIRED,
				},
			);
			if (!result) return null;
			return agentQuoteResponse(result);
		},

		cancelOpenAgentQuote: async (quoteId) => {
			const result = await update(
				"agent_quotes",
				[
					{ field: "id", value: quoteId },
					{
						field: "status",
						value: AGENT_QUOTE_CANCEL_SOURCES,
						operator: "in",
					},
				],
				{
					status: AgentQuoteStatus.CANCELED,
				},
			);
			if (!result) return null;
			return agentQuoteResponse(result);
		},

		listAgentQuotes: async (limit, starting_after, ending_before, where) => {
			const filters: Where[] = [];
			if (where?.agent_identity_id) {
				filters.push({
					field: "agent_identity_id",
					value: where.agent_identity_id,
				});
			}
			if (where?.customer_id) {
				filters.push({ field: "customer_id", value: where.customer_id });
			}
			if (where?.status) filters.push({ field: "status", value: where.status });
			const { rows: results, hasMore } = await cursorPage(
				"agent_quotes",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
				},
			);

			return {
				object: "list" as const,
				data: results.map(agentQuoteResponse),
				has_more: hasMore,
			};
		},

		createAgentOrder: async (order) => {
			const timestamps = createTimestampPair();
			const result = await create("agent_orders", {
				quote_id: order.quote_id,
				agent_identity_id: order.agent_identity_id,
				authorization_policy_id: order.authorization_policy_id,
				customer_id: order.customer_id,
				mode: order.mode,
				currency: order.currency,
				provider: order.provider,
				status: order.status,
				total_amount: order.total_amount,
				approval_required: order.approval_required,
				required_approvals: order.required_approvals,
				approval_count: 0,
				approval_expires_at: new Date(order.approval_expires_at * 1000),
				approved_at:
					order.approved_at !== undefined && order.approved_at !== null
						? new Date(order.approved_at * 1000)
						: null,
				approved_by_type: order.approved_by_type ?? null,
				approved_by_id: order.approved_by_id ?? null,
				line_items: order.line_items.map(agentLineItemStorage),
				metadata: order.metadata ?? {},
				...timestamps,
			});
			return agentOrderResponse(result);
		},

		findAgentOrderById: async (orderId) => {
			const result = await findOne("agent_orders", [
				{ field: "id", value: orderId },
			]);
			if (!result) return null;
			return agentOrderResponse(result);
		},

		findAgentOrderByQuoteId: async (quoteId) => {
			const result = await findOne("agent_orders", [
				{ field: "quote_id", value: quoteId },
			]);
			if (!result) return null;
			return agentOrderResponse(result);
		},

		updateAgentOrder: async (orderId, data) => {
			const { approved_at, rejected_at, ...rest } = data;
			const updateData: Omit<typeof data, "approved_at" | "rejected_at"> & {
				approved_at?: Date | null;
				rejected_at?: Date | null;
			} = { ...rest };
			if (approved_at !== undefined) {
				updateData.approved_at = approved_at
					? new Date(approved_at * 1000)
					: null;
			}
			if (rejected_at !== undefined) {
				updateData.rejected_at = rejected_at
					? new Date(rejected_at * 1000)
					: null;
			}
			const result = await update(
				"agent_orders",
				[{ field: "id", value: orderId }],
				updateData,
			);
			if (!result) throw new Error(`Agent order ${orderId} not found`);
			return agentOrderResponse(result);
		},

		updateAgentOrderIfStatus: async (
			orderId,
			expectedStatuses,
			data,
			conditions,
		) => {
			const { approved_at, rejected_at, ...rest } = data;
			const updateData: Omit<typeof data, "approved_at" | "rejected_at"> & {
				approved_at?: Date | null;
				rejected_at?: Date | null;
			} = { ...rest };
			if (approved_at !== undefined) {
				updateData.approved_at = approved_at
					? new Date(approved_at * 1000)
					: null;
			}
			if (rejected_at !== undefined) {
				updateData.rejected_at = rejected_at
					? new Date(rejected_at * 1000)
					: null;
			}
			const filters: Where[] = [
				{ field: "id", value: orderId },
				{ field: "status", value: expectedStatuses, operator: "in" },
			];
			if (conditions?.approval_expires_after !== undefined) {
				filters.push({
					field: "approval_expires_at",
					value: new Date(conditions.approval_expires_after * 1000),
					operator: "gt",
				});
			}
			const result = await update("agent_orders", filters, updateData);
			if (!result) return null;
			return agentOrderResponse(result);
		},

		findAgentOrdersPastApprovalDeadline: async (before, limit, statuses) => {
			const due: DbAgentOrder[] = [];
			let after: string | undefined;
			while (due.length < limit) {
				const page = await findMany(
					"agent_orders",
					[
						{ field: "status", value: statuses, operator: "in" },
						{ field: "approval_expires_at", value: before, operator: "lte" },
						...afterSweepCursor(after),
					],
					{ limit, sortBy: { field: "id", direction: "asc" } },
				);
				if (!page.length) break;
				const clocked = new Set(
					(
						await findMany("customers", [
							{
								field: "id",
								value: [...new Set(page.map((order) => order.customer_id))],
								operator: "in",
							},
							{ field: "test_clock_id", value: null, operator: "ne" },
						])
					).map((customer) => customer.id),
				);
				for (const order of page) {
					if (clocked.has(order.customer_id)) continue;
					due.push(order);
					if (due.length === limit) break;
				}
				if (page.length < limit) break;
				after = page[page.length - 1]!.id;
			}
			return due.map(agentOrderResponse);
		},

		listAgentOrders: async (limit, starting_after, ending_before, where) => {
			const filters: Where[] = [];
			if (where?.agent_identity_id) {
				filters.push({
					field: "agent_identity_id",
					value: where.agent_identity_id,
				});
			}
			if (where?.customer_id) {
				filters.push({ field: "customer_id", value: where.customer_id });
			}
			if (where?.status) filters.push({ field: "status", value: where.status });
			const { rows: results, hasMore } = await cursorPage(
				"agent_orders",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
				},
			);

			return {
				object: "list" as const,
				data: results.map(agentOrderResponse),
				has_more: hasMore,
			};
		},

		createAgentOrderApproval: async (approval) => {
			const result = await create("agent_order_approvals", {
				agent_order_id: approval.agent_order_id,
				approved_by_type: approval.approved_by_type,
				approved_by_id: approval.approved_by_id,
				metadata: approval.metadata ?? {},
			});
			return agentOrderApprovalResponse(result);
		},

		findAgentOrderApprovalByApprover: async (orderId, approvedById) => {
			const result = await findOne("agent_order_approvals", [
				{ field: "agent_order_id", value: orderId },
				{ field: "approved_by_id", value: approvedById },
			]);
			return result ? agentOrderApprovalResponse(result) : null;
		},

		countAgentOrderApprovals: async (orderId) =>
			count("agent_order_approvals", [
				{ field: "agent_order_id", value: orderId },
			]),

		listAgentOrderApprovals: async (
			orderId,
			limit,
			starting_after,
			ending_before,
		) => {
			const { rows, hasMore } = await cursorPage(
				"agent_order_approvals",
				[{ field: "agent_order_id", value: orderId }],
				{ limit, startingAfter: starting_after, endingBefore: ending_before },
			);
			return {
				object: "list",
				data: rows.map(agentOrderApprovalResponse),
				has_more: hasMore,
			} satisfies AdapterList<AgentOrderApprovalListResponse>;
		},
	};
};
