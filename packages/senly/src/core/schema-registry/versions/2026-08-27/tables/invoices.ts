/**
 * Version snapshot: 2026-08-27
 * Table: invoices
 *
 * Source of truth for `invoiceSchema` at the pre-production 2026-08-27 baseline.
 */
import {
	and,
	check,
	column,
	dateRange,
	defineTable,
	foreignKey,
	index,
	nonNegative,
	unique,
} from "@senly/schema";

export const invoiceSchema = defineTable(
	"invoices",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		number: column.string("number", { length: 20 }).notNull(),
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
		subtotal: column.integer("subtotal").default(0).notNull(),
		tax: column.integer("tax").default(0).notNull(),
		discount: column.integer("discount").default(0).notNull(),
		total: column.integer("total").default(0).notNull(),
		amountPaid: column.integer("amount_paid").default(0).notNull(),
		amountDue: column.integer("amount_due").default(0).notNull(),
		currency: column
			.enum("currency", ["KES"] as const, { enumName: "currency_type" })
			.default("KES")
			.notNull(),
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
		customerName: column.string("customer_name", { length: 255 }),
		customerEmail: column.string("customer_email", { length: 255 }),
		customerPhone: column.string("customer_phone", { length: 20 }),
		paymentToken: column.string("payment_token", { length: 255 }),
		description: column.text("description"),
		metadata: column.json("metadata"),
		finalizedAt: column.timestamptz("finalized_at"),
		paidAt: column.timestamptz("paid_at"),
		voidedAt: column.timestamptz("voided_at"),
		markedUncollectibleAt: column.timestamptz("marked_uncollectible_at"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column.timestamptz("updated_at").notNull().runtimeOnUpdateNow(),
	},
	(table) => ({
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
		invoicesDueDateIdxIndex: index("invoices_due_date_idx").on(
			table.dueDate,
			table.status,
		),
		invoicesNextAttemptIdxIndex: index("invoices_next_attempt_idx").on(
			table.nextPaymentAttempt,
			table.status,
		),
		invoicesNumberIdxUnique: unique("invoices_number_idx").on(table.number),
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
				),
			),
		// Money-shape checks are comparison-only by design: arithmetic in CHECK
		// expressions is not portable (the schema compiler refuses it), so the
		// identities total = subtotal + tax - discount and amountDue =
		// total - amountPaid are enforced by the invoice-construction service on
		// every write. The database still enforces the stored-value shape below:
		// no negative components, payments never exceeding the total.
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
			and(table.amountPaid.gte(0), table.amountPaid.lte(table.total)),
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
	}),
);
