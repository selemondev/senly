import {
	column,
	defineTable,
	foreignKey,
	index,
	nonNegative,
	unique,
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
		phases: column.json("phases").default([]).notNull(),
		appliedPhases: column.integer("applied_phases").default(0).notNull(),
		nextPhaseAt: column.timestamptz("next_phase_at"),
		completedAt: column.timestamptz("completed_at"),
		canceledAt: column.timestamptz("canceled_at"),
		failedAt: column.timestamptz("failed_at"),
		lastError: column.json("last_error"),
		metadata: column.json("metadata"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		subscriptionScheduleSubscriptionIdxIndex: index(
			"subscription_schedule_subscription_idx",
		).on(table.subscriptionId),
		subscriptionScheduleCustomerIdxIndex: index(
			"subscription_schedule_customer_idx",
		).on(table.customerId),
		subscriptionScheduleStatusNextPhaseIdxIndex: index(
			"subscription_schedule_status_next_phase_idx",
		).on(table.status, table.nextPhaseAt),
		subscriptionSchedulePendingIdxUnique: unique(
			"subscription_schedule_pending_idx",
		)
			.on(table.subscriptionId)
			.when(table.status.eq("PENDING")),
		subscriptionScheduleAppliedPhasesCheck: nonNegative(
			"subscription_schedule_applied_phases_non_negative",
			table.appliedPhases,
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
	}),
);
