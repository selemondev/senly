/**
 * Version snapshot: 2026-08-27
 * Table: transactions
 *
 * Source of truth for `transactionSchema` at the pre-production 2026-08-27 baseline.
 */
import {
	column,
	defineTable,
	foreignKey,
	index,
	positive,
	unique,
} from "@senly/schema";

export const transactionSchema = defineTable(
	"transactions",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		customerId: column.uuid("customer_id").notNull(),
		paymentIntentId: column.uuid("payment_intent_id").notNull(),
		amount: column.integer("amount").notNull(),
		currency: column
			.enum("currency", ["KES"] as const, { enumName: "currency_type" })
			.default("KES")
			.notNull(),
		type: column
			.enum("type", ["PAYMENT", "REFUND"] as const, {
				enumName: "transaction_type",
			})
			.default("PAYMENT")
			.notNull(),
		status: column
			.enum("status", ["PENDING", "COMPLETED", "FAILED", "REVERSED"] as const, {
				enumName: "transaction_status",
			})
			.default("PENDING")
			.notNull(),
		paymentProvider: column
			.enum("payment_provider", ["DARAJA"] as const, {
				enumName: "provider_type",
			})
			.default("DARAJA")
			.notNull(),
		providerReference: column
			.string("provider_reference", { length: 255 })
			.notNull(),
		providerMetadata: column.json("provider_metadata"),
		description: column.text("description"),
		metadata: column.json("metadata"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		transactionsCustomerIdxIndex: index("transactions_customer_idx").on(
			table.customerId,
			table.createdAt,
		),
		transactionsPaymentIntentIdxIndex: index(
			"transactions_payment_intent_idx",
		).on(table.paymentIntentId),
		transactionsStatusIdxIndex: index("transactions_status_idx").on(
			table.status,
			table.createdAt,
		),
		transactionsCustomerTypeStatusIdxIndex: index(
			"transactions_customer_type_status_idx",
		).on(table.customerId, table.type, table.status),
		transactionsProviderReferenceIdxUnique: unique(
			"transactions_provider_reference_idx",
		).on(table.providerReference),
		transactionsAmountCheck: positive(
			"transactions_amount_check",
			table.amount,
		),
		transactionsCustomerIdCustomersIdFk0ForeignKey: foreignKey(
			"transactions_customer_id_customers_id_fk_0",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
		transactionsPaymentIntentIdPaymentIntentsIdFk1ForeignKey: foreignKey(
			"transactions_payment_intent_id_payment_intents_id_fk_1",
		)
			.columns(table.paymentIntentId)
			.references((schema) => schema.paymentIntentSchema!.id!)
			.onDelete("restrict"),
	}),
);
