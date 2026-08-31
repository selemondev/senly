/**
 * Version snapshot: 2026-08-27
 * Table: subscription_schedules
 *
 * Source of truth for `subscriptionScheduleSchema` at the pre-production 2026-08-27 baseline.
 */
import {
	check,
	column,
	defineTable,
	foreignKey,
	index,
	or,
	positiveWhenPresent,
} from "@senly/schema";

export const subscriptionScheduleSchema = defineTable(
	"subscription_schedules",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		subscriptionId: column.uuid("subscription_id").notNull(),
		customerId: column.uuid("customer_id").notNull(),
		status: column
			.enum("status", ["PENDING", "COMPLETED", "CANCELED", "FAILED"] as const, {
				enumName: "subscription_schedule_status",
			})
			.default("PENDING")
			.notNull(),
		scheduledAt: column.timestamptz("scheduled_at").notNull(),
		newPriceId: column.uuid("new_price_id"),
		newQuantity: column.integer("new_quantity"),
		newPaymentMethodId: column.uuid("new_payment_method_id"),
		cancelAtScheduledTime: column
			.boolean("cancel_at_scheduled_time")
			.default(false)
			.notNull(),
		executedAt: column.timestamptz("executed_at"),
		failedAt: column.timestamptz("failed_at"),
		error: column.text("error"),
		metadata: column.json("metadata"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column.timestamptz("updated_at").notNull().runtimeOnUpdateNow(),
	},
	(table) => ({
		subscriptionScheduleSubscriptionIdxIndex: index(
			"subscription_schedule_subscription_idx",
		).on(table.subscriptionId),
		subscriptionScheduleCustomerIdxIndex: index(
			"subscription_schedule_customer_idx",
		).on(table.customerId),
		subscriptionScheduleStatusScheduledIdxIndex: index(
			"subscription_schedule_status_scheduled_idx",
		).on(table.status, table.scheduledAt),
		subscriptionScheduleHasChangeCheck: check(
			"subscription_schedule_has_change",
			or(
				table.newPriceId.isNotNull(),
				table.newQuantity.isNotNull(),
				table.newPaymentMethodId.isNotNull(),
				table.cancelAtScheduledTime.eq(true),
			),
		),
		subscriptionScheduleQuantityPositiveCheck: positiveWhenPresent(
			"subscription_schedule_quantity_positive",
			table.newQuantity,
		),
		subscriptionSchedulesSubscriptionIdSubscriptionsIdFk0ForeignKey: foreignKey(
			"subscription_schedules_subscription_id_subscriptions_id_fk_0",
		)
			.columns(table.subscriptionId)
			.references((schema) => schema.subscriptionSchema!.id!)
			.onDelete("cascade"),
		subscriptionSchedulesCustomerIdCustomersIdFk1ForeignKey: foreignKey(
			"subscription_schedules_customer_id_customers_id_fk_1",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
		subscriptionSchedulesNewPriceIdPricesIdFk2ForeignKey: foreignKey(
			"subscription_schedules_new_price_id_prices_id_fk_2",
		)
			.columns(table.newPriceId)
			.references((schema) => schema.priceSchema!.id!)
			.onDelete("restrict"),
		subscriptionSchedulesNewPaymentMethodIdPaymentMethodsIdFk3ForeignKey:
			foreignKey("subscription_schedules_new_payment_method_fk")
				.columns(table.newPaymentMethodId)
				.references((schema) => schema.paymentMethodSchema!.id!)
				.onDelete("set_null"),
	}),
);
