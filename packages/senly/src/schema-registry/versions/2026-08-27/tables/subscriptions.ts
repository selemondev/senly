import {
	and,
	check,
	column,
	dateRange,
	defineTable,
	foreignKey,
	index,
	or,
} from "@senly/schema";

export const subscriptionSchema = defineTable(
	"subscriptions",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		customerId: column.uuid("customer_id").notNull(),
		paymentMethodId: column.uuid("payment_method_id"),
		discountId: column.uuid("discount_id"),
		additionalDiscountIds: column
			.json("additional_discount_ids")
			.default([])
			.notNull(),
		status: column
			.enum(
				"status",
				[
					"INCOMPLETE",
					"INCOMPLETE_EXPIRED",
					"TRIALING",
					"ACTIVE",
					"PAST_DUE",
					"CANCELED",
					"UNPAID",
					"PAUSED",
				] as const,
				{ enumName: "subscription_status_type" },
			)
			.default("INCOMPLETE")
			.notNull(),
		currentPeriodStart: column.timestamptz("current_period_start").notNull(),
		currentPeriodEnd: column.timestamptz("current_period_end").notNull(),
		trialStart: column.timestamptz("trial_start"),
		trialEnd: column.timestamptz("trial_end"),
		cancelAtPeriodEnd: column
			.boolean("cancel_at_period_end")
			.default(false)
			.notNull(),
		canceledAt: column.timestamptz("canceled_at"),
		cancelAt: column.timestamptz("cancel_at"),
		collectionMethod: column
			.enum(
				"collection_method",
				["CHARGE_AUTOMATICALLY", "SEND_INVOICE"] as const,
				{ enumName: "collection_method_type" },
			)
			.default("CHARGE_AUTOMATICALLY")
			.notNull(),
		daysUntilDue: column.integer("days_until_due"),
		endedAt: column.timestamptz("ended_at"),
		pendingProrationAdjustment: column
			.bigint("pending_proration_adjustment")
			.default(0n)
			.notNull(),
		pendingProrationTax: column
			.bigint("pending_proration_tax")
			.default(0n)
			.notNull(),
		metadata: column.json("metadata"),
		testClockId: column.uuid("test_clock_id"),
		currency: column.string("currency", { length: 3 }).notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
		pausedAt: column.timestamptz("paused_at"),
		resumesAt: column.timestamptz("resumes_at"),
		resumeProratedPeriodEnd: column.timestamptz("resume_prorated_period_end"),
		billingCycleAnchor: column.timestamptz("billing_cycle_anchor"),
		billingTimeZone: column
			.string("billing_time_zone", { length: 64 })
			.default("UTC")
			.notNull(),
		finalInvoiceDueAt: column.timestamptz("final_invoice_due_at"),
		trialReminderSentFor: column.timestamptz("trial_reminder_sent_for"),
		renewalReminderSentFor: column.timestamptz("renewal_reminder_sent_for"),
		trialMissingPaymentMethod: column
			.enum(
				"trial_missing_payment_method",
				["CANCEL", "CREATE_INVOICE"] as const,
				{
					enumName: "trial_missing_payment_method_type",
				},
			)
			.default("CREATE_INVOICE")
			.notNull(),
		usageInvoiceDueAt: column.timestamptz("usage_invoice_due_at"),
		usagePeriodStart: column.timestamptz("usage_period_start"),
		usagePeriodEnd: column.timestamptz("usage_period_end"),
		billingThresholdAmountGte: column.bigint("billing_threshold_amount_gte"),
		dunning: column.json("dunning"),
	},
	(table) => ({
		subscriptionsCurrencyCheck: check(
			"subscriptions_currency_check",
			table.currency.matches("^[A-Z]{3}$"),
		),
		subscriptionsCustomerStatusIdxIndex: index(
			"subscriptions_customer_status_idx",
		).on(table.customerId, table.status),
		subscriptionsResumesAtIdxIndex: index("subscriptions_resumes_at_idx").on(
			table.resumesAt,
			table.status,
		),
		subscriptionsStatusIdxIndex: index("subscriptions_status_idx").on(
			table.status,
		),
		subscriptionsDiscountStatusIdxIndex: index(
			"subscriptions_discount_status_idx",
		).on(table.discountId, table.status),
		subscriptionsPaymentMethodIdxIndex: index(
			"subscriptions_payment_method_idx",
		).on(table.paymentMethodId),
		subscriptionsPeriodEndIdxIndex: index("subscriptions_period_end_idx").on(
			table.currentPeriodEnd,
			table.status,
		),
		subscriptionsTrialEndIdxIndex: index("subscriptions_trial_end_idx").on(
			table.trialEnd,
			table.status,
		),
		subscriptionsCollectionMethodDaysCheck: check(
			"subscriptions_collection_method_days_check",
			or(
				and(
					table.collectionMethod.eq("SEND_INVOICE"),
					table.daysUntilDue.isNotNull(),
					table.daysUntilDue.gt(0),
				),
				table.collectionMethod.eq("CHARGE_AUTOMATICALLY"),
			),
		),
		subscriptionsPeriodRangeCheck: dateRange(
			"subscriptions_period_range_check",
			{
				start: table.currentPeriodStart,
				end: table.currentPeriodEnd,
				nullable: false,
			},
		),
		subscriptionsTrialRangeCheck: dateRange("subscriptions_trial_range_check", {
			start: table.trialStart,
			end: table.trialEnd,
		}),
		subscriptionsCustomerIdCustomersIdFk0ForeignKey: foreignKey(
			"subscriptions_customer_id_customers_id_fk_0",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
		subscriptionsPaymentMethodIdPaymentMethodsIdFk1ForeignKey: foreignKey(
			"subscriptions_payment_method_id_payment_methods_id_fk_1",
		)
			.columns(table.paymentMethodId)
			.references((schema) => schema.paymentMethodSchema!.id!)
			.onDelete("set_null"),
		subscriptionsDiscountIdDiscountsIdFk2ForeignKey: foreignKey(
			"subscriptions_discount_id_discounts_id_fk_2",
		)
			.columns(table.discountId)
			.references((schema) => schema.discountSchema!.id!)
			.onDelete("set_null"),
		subscriptionsTestClockIdxIndex: index("subscriptions_test_clock_idx").on(
			table.testClockId,
		),
		subscriptionsTestClockIdTestClocksIdFk0ForeignKey: foreignKey(
			"subscriptions_test_clock_id_test_clocks_id_fk_0",
		)
			.columns(table.testClockId)
			.references((schema) => schema.testClockSchema!.id!)
			.onDelete("restrict"),
	}),
);
