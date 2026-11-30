import {
	and,
	check,
	column,
	defineTable,
	foreignKey,
	index,
	or,
	requiredWhen,
	unique,
} from "@senly/schema";

export const checkoutSessionSchema = defineTable(
	"checkout_sessions",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		customerId: column.uuid("customer_id").notNull(),
		customerEmail: column.string("customer_email", { length: 255 }).notNull(),
		agentOrderId: column.uuid("agent_order_id"),
		mode: column
			.enum("mode", ["PAYMENT", "SUBSCRIPTION"] as const, {
				enumName: "checkout_session",
			})
			.default("PAYMENT")
			.notNull(),
		status: column
			.enum("status", ["OPEN", "COMPLETE", "EXPIRED"] as const, {
				enumName: "checkout_session_status",
			})
			.default("OPEN")
			.notNull(),
		successUrl: column.string("success_url", { length: 2048 }),
		cancelUrl: column.string("cancel_url", { length: 2048 }),
		publicToken: column.string("public_token", { length: 255 }),
		checkoutPath: column.string("checkout_path", { length: 2048 }),
		checkoutUrl: column.string("checkout_url", { length: 2048 }),
		paymentIntentId: column.uuid("payment_intent_id"),
		subscriptionId: column.uuid("subscription_id"),
		paymentLinkId: column.uuid("payment_link_id"),
		discountId: column.uuid("discount_id"),
		discountCodeId: column.uuid("discount_code_id"),
		additionalDiscounts: column
			.json("additional_discounts")
			.default([])
			.notNull(),
		allowPromotionCodes: column
			.boolean("allow_promotion_codes")
			.default(false)
			.notNull(),
		trialPeriodDays: column.integer("trial_period_days"),
		expiresAt: column.timestamptz("expires_at").notNull(),
		completedAt: column.timestamptz("completed_at"),
		metadata: column.json("metadata"),
		internalMetadata: column.json("internal_metadata"),
		testClockId: column.uuid("test_clock_id"),
		currency: column.string("currency", { length: 3 }).notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		checkoutSessionsCurrencyCheck: check(
			"checkout_sessions_currency_check",
			table.currency.matches("^[A-Z]{3}$"),
		),
		checkoutSessionCustomerIdxIndex: index("checkout_session_customer_idx").on(
			table.customerId,
		),
		checkoutSessionStatusIdxIndex: index("checkout_session_status_idx").on(
			table.status,
		),
		checkoutSessionExpiresAtIdxIndex: index(
			"checkout_session_expires_at_idx",
		).on(table.expiresAt, table.status),
		checkoutSessionPaymentLinkIdxIndex: index(
			"checkout_session_payment_link_idx",
		).on(table.paymentLinkId, table.status, table.expiresAt),
		checkoutSessionPublicTokenIdxUnique: unique(
			"checkout_session_public_token_idx",
		)
			.on(table.publicToken)
			.when(table.publicToken.isNotNull()),
		checkoutSessionAgentOrderIdxUnique: unique(
			"checkout_session_agent_order_idx",
		)
			.on(table.agentOrderId)
			.when(table.agentOrderId.isNotNull()),
		checkoutSessionCompletedAtCheck: requiredWhen(
			"checkout_session_completed_at_check",
			{ when: table.status.eq("COMPLETE"), require: table.completedAt },
		),
		checkoutSessionLinkFieldsCheck: check(
			"checkout_session_link_fields_check",
			or(
				and(
					table.publicToken.isNull(),
					table.checkoutPath.isNull(),
					table.checkoutUrl.isNull(),
				),
				and(
					table.publicToken.isNotNull(),
					table.checkoutPath.isNotNull(),
					table.checkoutUrl.isNotNull(),
				),
			),
		),
		checkoutSessionsCustomerIdCustomersIdFk0ForeignKey: foreignKey(
			"checkout_sessions_customer_id_customers_id_fk_0",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
		checkoutSessionsPaymentIntentIdPaymentIntentsIdFk1ForeignKey: foreignKey(
			"checkout_sessions_payment_intent_id_payment_intents_id_fk_1",
		)
			.columns(table.paymentIntentId)
			.references((schema) => schema.paymentIntentSchema!.id!)
			.onDelete("set_null"),
		checkoutSessionsSubscriptionIdSubscriptionsIdFk2ForeignKey: foreignKey(
			"checkout_sessions_subscription_id_subscriptions_id_fk_2",
		)
			.columns(table.subscriptionId)
			.references((schema) => schema.subscriptionSchema!.id!)
			.onDelete("set_null"),
		checkoutSessionsPaymentLinkIdPaymentLinksIdFk3ForeignKey: foreignKey(
			"checkout_sessions_payment_link_id_payment_links_id_fk_3",
		)
			.columns(table.paymentLinkId)
			.references((schema) => schema.paymentLinkSchema!.id!)
			.onDelete("set_null"),
		checkoutSessionsDiscountIdDiscountsIdFk4ForeignKey: foreignKey(
			"checkout_sessions_discount_id_discounts_id_fk_4",
		)
			.columns(table.discountId)
			.references((schema) => schema.discountSchema!.id!)
			.onDelete("restrict"),
		checkoutSessionsDiscountCodeFk: foreignKey(
			"checkout_sessions_discount_code_fk",
		)
			.columns(table.discountCodeId)
			.references((schema) => schema.discountCodeSchema!.id!)
			.onDelete("set_null"),
		checkoutSessionsTestClockIdxIndex: index(
			"checkout_sessions_test_clock_idx",
		).on(table.testClockId),
		checkoutSessionsTestClockIdTestClocksIdFk0ForeignKey: foreignKey(
			"checkout_sessions_test_clock_id_test_clocks_id_fk_0",
		)
			.columns(table.testClockId)
			.references((schema) => schema.testClockSchema!.id!)
			.onDelete("restrict"),
	}),
);
