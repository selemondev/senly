import {
	and,
	check,
	column,
	dateRange,
	defineTable,
	foreignKey,
	index,
	nonNegative,
	requiredWhen,
	unique,
} from "@senly/schema";

export const invoiceSchema = defineTable(
	"invoices",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		number: column.string("number", { length: 20 }),
		paymentIntentId: column.uuid("payment_intent_id"),
		customerId: column.uuid("customer_id").notNull(),
		subscriptionId: column.uuid("subscription_id"),
		paymentMethodId: column.uuid("payment_method_id"),
		status: column
			.enum(
				"status",
				["DRAFT", "OPEN", "PAID", "VOID", "UNCOLLECTIBLE"] as const,
				{ enumName: "invoice_status" },
			)
			.default("DRAFT")
			.notNull(),
		subtotal: column.bigint("subtotal").default(0n).notNull(),
		tax: column.bigint("tax").default(0n).notNull(),
		discount: column.bigint("discount").default(0n).notNull(),
		total: column.bigint("total").default(0n).notNull(),
		amountPaid: column.bigint("amount_paid").default(0n).notNull(),
		amountDue: column.bigint("amount_due").default(0n).notNull(),
		balanceApplied: column.bigint("balance_applied").default(0n).notNull(),
		amountCredited: column.bigint("amount_credited").default(0n).notNull(),
		taxCredited: column.bigint("tax_credited").default(0n).notNull(),
		currency: column.string("currency", { length: 3 }).notNull(),
		periodStart: column.timestamptz("period_start"),
		periodEnd: column.timestamptz("period_end"),
		dueDate: column.timestamptz("due_date"),
		collectionMethod: column
			.enum(
				"collection_method",
				["CHARGE_AUTOMATICALLY", "SEND_INVOICE"] as const,
				{ enumName: "collection_method_type" },
			)
			.default("CHARGE_AUTOMATICALLY")
			.notNull(),
		autoAdvance: column.boolean("auto_advance").default(true).notNull(),
		attemptCount: column.integer("attempt_count").default(0).notNull(),
		nextPaymentAttempt: column.timestamptz("next_payment_attempt"),
		dunningStartedAt: column.timestamptz("dunning_started_at"),
		dunningRemindedAttempt: column.integer("dunning_reminded_attempt"),
		lastFailureCode: column.string("last_failure_code", { length: 100 }),
		prorationPurpose: column.string("proration_purpose", { length: 20 }),
		partialPayments: column.enum(
			"partial_payments",
			["allowed", "disallowed"] as const,
			{ enumName: "invoice_partial_payments" },
		),
		customerName: column.string("customer_name", { length: 255 }),
		customerEmail: column.string("customer_email", { length: 255 }),
		customerPhone: column.string("customer_phone", { length: 20 }),
		paymentToken: column.string("payment_token", { length: 255 }),
		description: column.text("description"),
		metadata: column.json("metadata"),
		externalReferences: column.json("external_references"),
		finalizedAt: column.timestamptz("finalized_at"),
		paidAt: column.timestamptz("paid_at"),
		voidedAt: column.timestamptz("voided_at"),
		markedUncollectibleAt: column.timestamptz("marked_uncollectible_at"),
		testClockId: column.uuid("test_clock_id"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
		billingReason: column.enum("billing_reason", ["THRESHOLD"] as const, {
			enumName: "invoice_billing_reason",
		}),
		vatBasis: column.string("vat_basis", { length: 10 }),
	},
	(table) => ({
		invoicesCurrencyCheck: check(
			"invoices_currency_check",
			table.currency.matches("^[A-Z]{3}$"),
		),
		invoicesCustomerStatusIdxIndex: index("invoices_customer_status_idx").on(
			table.customerId,
			table.status,
		),
		invoicesPaymentIntentIdxIndex: index("invoices_payment_intent_idx").on(
			table.paymentIntentId,
		),
		invoicesPaymentIntentIdPaymentIntentsIdFkForeignKey: foreignKey(
			"invoices_payment_intent_id_payment_intents_id_fk",
		)
			.columns(table.paymentIntentId)
			.references((schema) => schema.paymentIntentSchema!.id!)
			.onDelete("restrict"),
		invoicesSubscriptionIdxIndex: index("invoices_subscription_idx").on(
			table.subscriptionId,
		),
		invoicesStatusIdxIndex: index("invoices_status_idx").on(table.status),
		invoicesCustomerIdIdxIndex: index("invoices_customer_id_idx").on(
			table.customerId,
			table.id,
		),
		invoicesDueDateIdxIndex: index("invoices_due_date_idx").on(
			table.dueDate,
			table.status,
		),
		invoicesNextAttemptIdxIndex: index("invoices_next_attempt_idx").on(
			table.nextPaymentAttempt,
			table.status,
		),
		invoicesFinalizedAtIdxIndex: index("invoices_finalized_at_idx").on(
			table.finalizedAt,
		),
		invoicesVoidedAtIdxIndex: index("invoices_voided_at_idx").on(
			table.voidedAt,
		),
		invoicesMarkedUncollectibleAtIdxIndex: index(
			"invoices_marked_uncollectible_at_idx",
		).on(table.markedUncollectibleAt),
		invoicesNumberIdxUnique: unique("invoices_number_idx")
			.on(table.number)
			.when(table.number.isNotNull()),
		invoicesPaymentTokenIdxUnique: unique("invoices_payment_token_idx")
			.on(table.paymentToken)
			.when(table.paymentToken.isNotNull()),
		invoicesSubscriptionPeriodIdxUnique: unique(
			"invoices_subscription_period_idx",
		)
			.on(table.subscriptionId, table.periodStart)
			.when(
				and(
					table.subscriptionId.isNotNull(),
					table.periodStart.isNotNull(),
					table.status.ne("VOID"),
					table.prorationPurpose.isNull(),
				),
			),
		// CHECK arithmetic is not portable, so the invoice service enforces totals and the database only the stored-value shape.
		invoicesSubtotalNonNegativeCheck: nonNegative(
			"invoices_subtotal_non_negative_check",
			table.subtotal,
		),
		invoicesTaxNonNegativeCheck: nonNegative(
			"invoices_tax_non_negative_check",
			table.tax,
		),
		invoicesDiscountNonNegativeCheck: nonNegative(
			"invoices_discount_non_negative_check",
			table.discount,
		),
		invoicesTotalNonNegativeCheck: nonNegative(
			"invoices_total_non_negative_check",
			table.total,
		),
		invoicesAmountDueNonNegativeCheck: nonNegative(
			"invoices_amount_due_non_negative_check",
			table.amountDue,
		),
		invoicesAmountPaidCheck: check(
			"invoices_amount_paid_check",
			and(table.amountPaid.gte(0n), table.amountPaid.lte(table.total)),
		),
		invoicesNumberCheck: requiredWhen("invoices_number_check", {
			when: table.finalizedAt.isNotNull(),
			require: table.number,
		}),
		invoicesBalanceAppliedNonNegativeCheck: nonNegative(
			"invoices_balance_applied_non_negative_check",
			table.balanceApplied,
		),
		invoicesAmountCreditedNonNegativeCheck: nonNegative(
			"invoices_amount_credited_non_negative_check",
			table.amountCredited,
		),
		invoicesTaxCreditedNonNegativeCheck: nonNegative(
			"invoices_tax_credited_non_negative_check",
			table.taxCredited,
		),
		invoicesPeriodRangeCheck: dateRange("invoices_period_range_check", {
			start: table.periodStart,
			end: table.periodEnd,
		}),
		invoicesCustomerIdCustomersIdFk0ForeignKey: foreignKey(
			"invoices_customer_id_customers_id_fk_0",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
		invoicesSubscriptionIdSubscriptionsIdFk1ForeignKey: foreignKey(
			"invoices_subscription_id_subscriptions_id_fk_1",
		)
			.columns(table.subscriptionId)
			.references((schema) => schema.subscriptionSchema!.id!)
			.onDelete("set_null"),
		invoicesPaymentMethodIdPaymentMethodsIdFk2ForeignKey: foreignKey(
			"invoices_payment_method_id_payment_methods_id_fk_2",
		)
			.columns(table.paymentMethodId)
			.references((schema) => schema.paymentMethodSchema!.id!)
			.onDelete("set_null"),
		invoicesTestClockIdxIndex: index("invoices_test_clock_idx").on(
			table.testClockId,
		),
		invoicesTestClockIdTestClocksIdFk0ForeignKey: foreignKey(
			"invoices_test_clock_id_test_clocks_id_fk_0",
		)
			.columns(table.testClockId)
			.references((schema) => schema.testClockSchema!.id!)
			.onDelete("restrict"),
	}),
);
