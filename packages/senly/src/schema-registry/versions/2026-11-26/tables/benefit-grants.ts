import {
	and,
	column,
	defineTable,
	foreignKey,
	index,
	requiredWhen,
	unique,
} from "@senly/schema";

export const benefitGrantSchema = defineTable(
	"benefit_grants",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		benefitId: column.uuid("benefit_id").notNull(),
		customerId: column.uuid("customer_id").notNull(),
		subscriptionId: column.uuid("subscription_id"),
		paymentIntentId: column.uuid("payment_intent_id"),
		subscriptionSeatId: column.uuid("subscription_seat_id"),
		status: column
			.enum("status", ["PENDING", "GRANTED", "REVOKED", "FAILED"] as const, {
				enumName: "benefit_grant_status",
			})
			.default("PENDING")
			.notNull(),
		grantedAt: column.timestamptz("granted_at"),
		revokedAt: column.timestamptz("revoked_at"),
		expiresAt: column.timestamptz("expires_at"),
		properties: column.json("properties").default({}).notNull(),
		error: column.text("error"),
		metadata: column.json("metadata"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		benefitGrantsCustomerStatusIdxIndex: index(
			"benefit_grants_customer_status_idx",
		).on(table.customerId, table.status),
		benefitGrantsBenefitIdxIndex: index("benefit_grants_benefit_idx").on(
			table.benefitId,
		),
		benefitGrantsSubscriptionIdxIndex: index(
			"benefit_grants_subscription_idx",
		).on(table.subscriptionId),
		benefitGrantsPaymentIntentIdxIndex: index(
			"benefit_grants_payment_intent_idx",
		).on(table.paymentIntentId),
		benefitGrantsExpiresIdxIndex: index("benefit_grants_expires_idx").on(
			table.expiresAt,
		),
		benefitGrantsSubscriptionSeatIdxIndex: index(
			"benefit_grants_subscription_seat_idx",
		).on(table.subscriptionSeatId),
		benefitGrantsSubscriptionScopedIdxUnique: unique(
			"benefit_grants_subscription_scoped_idx",
		)
			.on(table.benefitId, table.customerId, table.subscriptionId)
			.when(
				and(
					table.subscriptionId.isNotNull(),
					table.subscriptionSeatId.isNull(),
				),
			),
		benefitGrantsSeatScopedIdxUnique: unique("benefit_grants_seat_scoped_idx")
			.on(table.benefitId, table.subscriptionSeatId)
			.when(table.subscriptionSeatId.isNotNull()),
		benefitGrantsPaymentScopedIdxUnique: unique(
			"benefit_grants_payment_scoped_idx",
		)
			.on(table.benefitId, table.customerId, table.paymentIntentId)
			.when(table.subscriptionId.isNull()),
		benefitGrantsManualScopedIdxUnique: unique(
			"benefit_grants_manual_scoped_idx",
		)
			.on(table.benefitId, table.customerId)
			.when(and(table.subscriptionId.isNull(), table.paymentIntentId.isNull())),
		benefitGrantsGrantedAtCheck: requiredWhen(
			"benefit_grants_granted_at_check",
			{
				when: table.status.eq("GRANTED"),
				require: table.grantedAt,
			},
		),
		benefitGrantsRevokedAtCheck: requiredWhen(
			"benefit_grants_revoked_at_check",
			{
				when: table.status.eq("REVOKED"),
				require: table.revokedAt,
			},
		),
		benefitGrantsBenefitIdBenefitsIdFk0ForeignKey: foreignKey(
			"benefit_grants_benefit_id_benefits_id_fk_0",
		)
			.columns(table.benefitId)
			.references((schema) => schema.benefitSchema!.id!)
			.onDelete("restrict"),
		benefitGrantsCustomerIdCustomersIdFk1ForeignKey: foreignKey(
			"benefit_grants_customer_id_customers_id_fk_1",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
		benefitGrantsSubscriptionIdSubscriptionsIdFk2ForeignKey: foreignKey(
			"benefit_grants_subscription_id_subscriptions_id_fk_2",
		)
			.columns(table.subscriptionId)
			.references((schema) => schema.subscriptionSchema!.id!)
			.onDelete("set_null"),
		benefitGrantsPaymentIntentIdPaymentIntentsIdFk3ForeignKey: foreignKey(
			"benefit_grants_payment_intent_id_payment_intents_id_fk_3",
		)
			.columns(table.paymentIntentId)
			.references((schema) => schema.paymentIntentSchema!.id!)
			.onDelete("set_null"),
	}),
);
