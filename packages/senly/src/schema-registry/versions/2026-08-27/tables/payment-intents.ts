import {
	check,
	and,
	column,
	defineTable,
	foreignKey,
	freezeWhen,
	index,
	nonNegative,
	positive,
	requiredWhen,
	unique,
} from "@senly/schema";

export const paymentIntentSchema = defineTable(
	"payment_intents",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		customerId: column.uuid("customer_id").notNull(),
		amount: column.bigint("amount").notNull(),
		currency: column.string("currency", { length: 3 }).notNull(),
		phoneNumber: column.string("phone_number", { length: 20 }).notNull(),
		paymentProvider: column
			.string("payment_provider", { length: 50 })
			.notNull(),
		status: column
			.enum(
				"status",
				[
					"REQUIRES_CONFIRMATION",
					"PROCESSING",
					"REQUIRES_ACTION",
					"SUCCEEDED",
					"FAILED",
					"CANCELED",
				] as const,
				{ enumName: "payment_intent_status" },
			)
			.default("REQUIRES_CONFIRMATION")
			.notNull(),
		subscriptionId: column.uuid("subscription_id"),
		invoiceId: column.uuid("invoice_id"),
		providerTransactionId: column.string("provider_transaction_id", {
			length: 255,
		}),
		providerMetadata: column.json("provider_metadata"),
		idempotencyKey: column.string("idempotency_key", { length: 255 }),
		description: column.text("description"),
		lastError: column.json("last_error"),
		metadata: column.json("metadata"),
		completedAt: column.timestamptz("completed_at"),
		canceledAt: column.timestamptz("canceled_at"),
		testClockId: column.uuid("test_clock_id"),
		latestAttemptId: column.uuid("latest_attempt_id"),
		amountReceived: column.bigint("amount_received").default(0n).notNull(),
		reconciliationRequiredAt: column.timestamptz("reconciliation_required_at"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		paymentIntentsCurrencyCheck: check(
			"payment_intents_currency_check",
			table.currency.matches("^[A-Z]{3}$"),
		),
		paymentIntentCustomerIdxIndex: index("payment_intent_customer_idx").on(
			table.customerId,
		),
		paymentIntentStatusIdxIndex: index("payment_intent_status_idx").on(
			table.status,
			table.createdAt,
		),
		paymentIntentInvoiceIdxIndex: index("payment_intent_invoice_idx").on(
			table.invoiceId,
		),
		paymentIntentSubscriptionIdxIndex: index(
			"payment_intent_subscription_idx",
		).on(table.subscriptionId),
		paymentIntentCustomerStatusIdxIndex: index(
			"payment_intent_customer_status_idx",
		).on(table.customerId, table.status),
		paymentIntentIdempotencyKeyIdxUnique: unique(
			"payment_intent_idempotency_key_idx",
		)
			.on(table.idempotencyKey)
			.when(table.idempotencyKey.isNotNull()),
		paymentIntentProviderTransactionIdxUnique: unique(
			"payment_intent_provider_transaction_idx",
		)
			.on(table.providerTransactionId)
			.when(table.providerTransactionId.isNotNull()),
		paymentIntentOpenInvoiceIdxUnique: unique("payment_intent_open_invoice_idx")
			.on(table.invoiceId)
			.when(
				and(
					table.invoiceId.isNotNull(),
					table.status.in([
						"REQUIRES_CONFIRMATION",
						"PROCESSING",
						"REQUIRES_ACTION",
					]),
				),
			),
		paymentIntentAmountCheck: positive(
			"payment_intent_amount_check",
			table.amount,
		),
		paymentIntentAmountReceivedCheck: nonNegative(
			"payment_intent_amount_received_check",
			table.amountReceived,
		),
		paymentIntentCompletedAtCheck: requiredWhen(
			"payment_intent_completed_at_check",
			{ when: table.status.eq("SUCCEEDED"), require: table.completedAt },
		),
		paymentIntentCanceledAtCheck: requiredWhen(
			"payment_intent_canceled_at_check",
			{ when: table.status.eq("CANCELED"), require: table.canceledAt },
		),
		paymentIntentsCustomerIdCustomersIdFk0ForeignKey: foreignKey(
			"payment_intents_customer_id_customers_id_fk_0",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
		paymentIntentsSubscriptionIdSubscriptionsIdFk1ForeignKey: foreignKey(
			"payment_intents_subscription_id_subscriptions_id_fk_1",
		)
			.columns(table.subscriptionId)
			.references((schema) => schema.subscriptionSchema!.id!)
			.onDelete("set_null"),
		paymentIntentsInvoiceIdInvoicesIdFk2ForeignKey: foreignKey(
			"payment_intents_invoice_id_invoices_id_fk_2",
		)
			.columns(table.invoiceId)
			.references((schema) => schema.invoiceSchema!.id!)
			.onDelete("set_null"),
		paymentIntentTerminalFreeze: freezeWhen(table.status, ["SUCCEEDED"], {
			writable: [
				table.providerMetadata,
				table.lastError,
				table.latestAttemptId,
				table.amountReceived,
				table.updatedAt,
			],
		}),
		paymentIntentsTestClockIdxIndex: index("payment_intents_test_clock_idx").on(
			table.testClockId,
		),
		paymentIntentsTestClockIdTestClocksIdFk0ForeignKey: foreignKey(
			"payment_intents_test_clock_id_test_clocks_id_fk_0",
		)
			.columns(table.testClockId)
			.references((schema) => schema.testClockSchema!.id!)
			.onDelete("restrict"),
		paymentIntentLatestAttemptIdx: index(
			"payment_intent_latest_attempt_idx",
		).on(table.latestAttemptId),
		paymentIntentLatestAttemptFk: foreignKey("payment_intent_latest_attempt_fk")
			.columns(table.latestAttemptId)
			.references((schema) => schema.paymentAttemptSchema!.id!)
			.onDelete("restrict"),
	}),
);
