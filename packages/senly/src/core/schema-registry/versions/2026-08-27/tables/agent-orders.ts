/**
 * Version snapshot: 2026-08-27
 * Table: agent_orders
 *
 * Source of truth for `agentOrderSchema` at the pre-production 2026-08-27 baseline.
 */
import {
	and,
	check,
	column,
	defineTable,
	foreignKey,
	freezeWhen,
	index,
	or,
	positive,
	requiredWhen,
	unique,
} from "@senly/schema";
import { PaymentProviders } from "@senly/shared";

export const agentOrderSchema = defineTable(
	"agent_orders",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		quoteId: column.uuid("quote_id").notNull(),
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
			.enum(
				"status",
				[
					"REQUIRES_APPROVAL",
					"APPROVED",
					"CHECKOUT_CREATED",
					"COMPLETED",
					"CANCELED",
					"EXPIRED",
					"REJECTED",
				] as const,
				{ enumName: "agent_order_status" },
			)
			.default("REQUIRES_APPROVAL")
			.notNull(),
		totalAmount: column.integer("total_amount").notNull(),
		approvalRequired: column
			.boolean("approval_required")
			.default(true)
			.notNull(),
		requiredApprovals: column
			.integer("required_approvals")
			.default(1)
			.notNull(),
		approvalCount: column.integer("approval_count").default(0).notNull(),
		approvalExpiresAt: column.timestamptz("approval_expires_at").notNull(),
		lineItems: column.json("line_items").notNull(),
		approvedAt: column.timestamptz("approved_at"),
		approvedByType: column.string("approved_by_type", { length: 50 }),
		approvedById: column.string("approved_by_id", { length: 255 }),
		rejectedAt: column.timestamptz("rejected_at"),
		rejectedByType: column.string("rejected_by_type", { length: 50 }),
		rejectedById: column.string("rejected_by_id", { length: 255 }),
		rejectionReason: column.text("rejection_reason"),
		checkoutSessionId: column.uuid("checkout_session_id"),
		paymentIntentId: column.uuid("payment_intent_id"),
		invoiceId: column.uuid("invoice_id"),
		metadata: column.json("metadata").default({}).notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column.timestamptz("updated_at").notNull().runtimeOnUpdateNow(),
	},
	(table) => ({
		agentOrdersIdentityIdxIndex: index("agent_orders_identity_idx").on(
			table.agentIdentityId,
			table.createdAt,
		),
		agentOrdersStatusIdxIndex: index("agent_orders_status_idx").on(
			table.status,
			table.createdAt,
		),
		agentOrdersCustomerIdxIndex: index("agent_orders_customer_idx").on(
			table.customerId,
		),
		agentOrdersQuoteIdxUnique: unique("agent_orders_quote_idx").on(
			table.quoteId,
		),
		agentOrdersCheckoutSessionIdxIndex: index(
			"agent_orders_checkout_session_idx",
		).on(table.checkoutSessionId),
		agentOrdersPaymentModeCheck: check(
			"agent_orders_payment_mode_check",
			table.mode.eq("PAYMENT"),
		),
		agentOrdersApprovalRequiredCheck: check(
			"agent_orders_approval_required_check",
			table.approvalRequired.eq(true),
		),
		agentOrdersAttestorTypeCheck: check(
			"agent_orders_attestor_type_check",
			and(
				or(table.approvedByType.isNull(), table.approvedByType.eq("human")),
				or(table.rejectedByType.isNull(), table.rejectedByType.eq("human")),
			),
		),
		agentOrdersRequiredApprovalsCheck: positive(
			"agent_orders_required_approvals_check",
			table.requiredApprovals,
		),
		agentOrdersApprovalCountCheck: check(
			"agent_orders_approval_count_check",
			and(
				table.approvalCount.gte(0),
				table.approvalCount.lte(table.requiredApprovals),
			),
		),
		agentOrdersRejectedAtCheck: requiredWhen("agent_orders_rejected_at_check", {
			when: table.status.eq("REJECTED"),
			require: table.rejectedAt,
		}),
		agentOrdersRejectedByTypeCheck: requiredWhen(
			"agent_orders_rejected_by_type_check",
			{ when: table.status.eq("REJECTED"), require: table.rejectedByType },
		),
		agentOrdersRejectedByIdCheck: requiredWhen(
			"agent_orders_rejected_by_id_check",
			{ when: table.status.eq("REJECTED"), require: table.rejectedById },
		),
		agentOrdersRejectionReasonCheck: requiredWhen(
			"agent_orders_rejection_reason_check",
			{ when: table.status.eq("REJECTED"), require: table.rejectionReason },
		),
		agentOrdersTerminalFreeze: freezeWhen(table.status, [
			"COMPLETED",
			"REJECTED",
			"CANCELED",
			"EXPIRED",
		]),
		agentOrdersTotalAmountCheck: positive(
			"agent_orders_total_amount_check",
			table.totalAmount,
		),
		agentOrdersQuoteIdAgentQuotesIdFk0ForeignKey: foreignKey(
			"agent_orders_quote_id_agent_quotes_id_fk_0",
		)
			.columns(table.quoteId)
			.references((schema) => schema.agentQuoteSchema!.id!)
			.onDelete("restrict"),
		agentOrdersAgentIdentityIdAgentIdentitiesIdFk1ForeignKey: foreignKey(
			"agent_orders_agent_identity_id_agent_identities_id_fk_1",
		)
			.columns(table.agentIdentityId)
			.references((schema) => schema.agentIdentitySchema!.id!)
			.onDelete("restrict"),
		agentOrdersAuthorizationPolicyIdAgentAuthorizationPoliciesIdFk2ForeignKey:
			foreignKey("agent_orders_authorization_policy_id_fk")
				.columns(table.authorizationPolicyId)
				.references((schema) => schema.agentAuthorizationPolicySchema!.id!)
				.onDelete("restrict"),
		agentOrdersCustomerIdCustomersIdFk3ForeignKey: foreignKey(
			"agent_orders_customer_id_customers_id_fk_3",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
		agentOrdersCheckoutSessionIdCheckoutSessionsIdFk4ForeignKey: foreignKey(
			"agent_orders_checkout_session_id_checkout_sessions_id_fk_4",
		)
			.columns(table.checkoutSessionId)
			.references((schema) => schema.checkoutSessionSchema!.id!)
			.onDelete("set_null"),
		agentOrdersPaymentIntentIdPaymentIntentsIdFk5ForeignKey: foreignKey(
			"agent_orders_payment_intent_id_payment_intents_id_fk_5",
		)
			.columns(table.paymentIntentId)
			.references((schema) => schema.paymentIntentSchema!.id!)
			.onDelete("set_null"),
		agentOrdersInvoiceIdInvoicesIdFk6ForeignKey: foreignKey(
			"agent_orders_invoice_id_invoices_id_fk_6",
		)
			.columns(table.invoiceId)
			.references((schema) => schema.invoiceSchema!.id!)
			.onDelete("set_null"),
	}),
);
