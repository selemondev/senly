import {
	check,
	column,
	defineTable,
	foreignKey,
	positive,
} from "@senly/schema";

export const agentAuthorizationPolicyLimitSchema = defineTable(
	"agent_authorization_policy_limits",
	{
		policyId: column.uuid("policy_id").primaryKey(),
		currency: column.string("currency", { length: 3 }).primaryKey(),
		maxAmount: column.bigint("max_amount").notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		agentAuthPolicyLimitsCurrencyCheck: check(
			"agent_auth_policy_limits_currency_check",
			table.currency.matches("^[A-Z]{3}$"),
		),
		agentAuthPolicyLimitsMaxAmountCheck: positive(
			"agent_auth_policy_limits_max_amount_check",
			table.maxAmount,
		),
		agentAuthPolicyLimitsPolicyFk: foreignKey(
			"agent_auth_policy_limits_policy_fk",
		)
			.columns(table.policyId)
			.references((schema) => schema.agentAuthorizationPolicySchema!.id!)
			.onDelete("cascade"),
	}),
);
