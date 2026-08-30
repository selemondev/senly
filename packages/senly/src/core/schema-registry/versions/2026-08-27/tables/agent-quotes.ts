/**
 * Version snapshot: 2026-08-27
 * Table: agent_quotes
 *
 * Source of truth for `agentQuoteSchema` at the pre-production 2026-08-27 baseline.
 */
import {
	check,
	column,
	defineTable,
	foreignKey,
	index,
	positive,
} from "@senly/schema";
import { PaymentProviders } from "@senly/shared";

export const agentQuoteSchema = defineTable(
	"agent_quotes",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		agentIdentityId: column.uuid("agent_identity_id").notNull(),
		authorizationPolicyId: column.uuid("authorization_policy_id").notNull(),
		customerId: column.uuid("customer_id").notNull(),
		mode: column
			.enum("mode", ["PAYMENT", "SUBSCRIPTION"] as const, {
				enumName: "checkout_session",
			})
			.default("PAYMENT")
			.notNull(),
		currency: column
			.enum("currency", ["KES"] as const, { enumName: "currency_type" })
			.default("KES")
			.notNull(),
		provider: column
			.enum(
				"provider",
				Object.values(PaymentProviders) as [string, ...string[]],
				{ enumName: "provider_type" },
			)
			.default(PaymentProviders.DARAJA)
			.notNull(),
		status: column
			.enum("status", ["OPEN", "ACCEPTED", "EXPIRED", "CANCELED"] as const, {
				enumName: "agent_quote_status",
			})
			.default("OPEN")
			.notNull(),
		totalAmount: column.integer("total_amount").notNull(),
		approvalRequired: column
			.boolean("approval_required")
			.default(true)
			.notNull(),
		lineItems: column.json("line_items").notNull(),
		expiresAt: column.timestamptz("expires_at").notNull(),
		acceptedAt: column.timestamptz("accepted_at"),
		metadata: column.json("metadata").default({}).notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column.timestamptz("updated_at").notNull().runtimeOnUpdateNow(),
	},
	(table) => ({
		agentQuotesIdentityIdxIndex: index("agent_quotes_identity_idx").on(
			table.agentIdentityId,
			table.createdAt,
		),
		agentQuotesStatusIdxIndex: index("agent_quotes_status_idx").on(
			table.status,
			table.expiresAt,
		),
		agentQuotesCustomerIdxIndex: index("agent_quotes_customer_idx").on(
			table.customerId,
		),
		agentQuotesPaymentModeCheck: check(
			"agent_quotes_payment_mode_check",
			table.mode.eq("PAYMENT"),
		),
		agentQuotesApprovalRequiredCheck: check(
			"agent_quotes_approval_required_check",
			table.approvalRequired.eq(true),
		),
		agentQuotesTotalAmountCheck: positive(
			"agent_quotes_total_amount_check",
			table.totalAmount,
		),
		agentQuotesAgentIdentityIdAgentIdentitiesIdFk0ForeignKey: foreignKey(
			"agent_quotes_agent_identity_id_agent_identities_id_fk_0",
		)
			.columns(table.agentIdentityId)
			.references((schema) => schema.agentIdentitySchema!.id!)
			.onDelete("restrict"),
		agentQuotesAuthorizationPolicyIdAgentAuthorizationPoliciesIdFk1ForeignKey:
			foreignKey("agent_quotes_authorization_policy_id_fk")
				.columns(table.authorizationPolicyId)
				.references((schema) => schema.agentAuthorizationPolicySchema!.id!)
				.onDelete("restrict"),
		agentQuotesCustomerIdCustomersIdFk2ForeignKey: foreignKey(
			"agent_quotes_customer_id_customers_id_fk_2",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
	}),
);
