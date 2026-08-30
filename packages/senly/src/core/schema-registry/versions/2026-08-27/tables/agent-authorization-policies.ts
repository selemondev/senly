/**
 * Version snapshot: 2026-08-27
 * Table: agent_authorization_policies
 *
 * Source of truth for `agentAuthorizationPolicySchema` at the pre-production 2026-08-27 baseline.
 */
import {
	column,
	defineTable,
	foreignKey,
	index,
	positive,
} from "@senly/schema";
import { PaymentProviders } from "@senly/shared";

export const agentAuthorizationPolicySchema = defineTable(
	"agent_authorization_policies",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		agentIdentityId: column.uuid("agent_identity_id").notNull(),
		name: column.string("name", { length: 255 }).notNull(),
		active: column.boolean("active").default(true).notNull(),
		maxAmount: column.integer("max_amount").notNull(),
		allowedProviders: column
			.json("allowed_providers")
			.default([PaymentProviders.DARAJA])
			.notNull(),
		requiredApprovals: column
			.integer("required_approvals")
			.default(1)
			.notNull(),
		approvalWindowMinutes: column
			.integer("approval_window_minutes")
			.default(1440)
			.notNull(),
		metadata: column.json("metadata").default({}).notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column.timestamptz("updated_at").notNull().runtimeOnUpdateNow(),
	},
	(table) => ({
		agentAuthorizationPoliciesIdentityIdxIndex: index(
			"agent_authorization_policies_identity_idx",
		).on(table.agentIdentityId, table.createdAt),
		agentAuthorizationPoliciesActiveIdxIndex: index(
			"agent_authorization_policies_active_idx",
		).on(table.active),
		agentAuthorizationPoliciesMaxAmountCheck: positive(
			"agent_authorization_policies_max_amount_check",
			table.maxAmount,
		),
		agentAuthorizationPoliciesRequiredApprovalsCheck: positive(
			"agent_auth_policies_required_approvals_check",
			table.requiredApprovals,
		),
		agentAuthorizationPoliciesApprovalWindowCheck: positive(
			"agent_auth_policies_approval_window_check",
			table.approvalWindowMinutes,
		),
		agentAuthorizationPoliciesAgentIdentityIdAgentIdentitiesIdFk0ForeignKey:
			foreignKey("agent_auth_policies_agent_identity_id_fk")
				.columns(table.agentIdentityId)
				.references((schema) => schema.agentIdentitySchema!.id!)
				.onDelete("cascade"),
	}),
);
