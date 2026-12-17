import {
	column,
	defineTable,
	foreignKey,
	index,
	nonNegative,
	undeletable,
	unique,
} from "@senly/schema";

export const customerMeterCreditRemainderSchema = defineTable(
	"customer_meter_credit_remainders",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		customerMeterCreditId: column.uuid("customer_meter_credit_id").notNull(),
		customerId: column.uuid("customer_id").notNull(),
		meterId: column.uuid("meter_id").notNull(),
		testClockId: column.uuid("test_clock_id"),
		remaining: column.bigint("remaining").default(0n).notNull(),
		revoked: column.bigint("revoked").default(0n).notNull(),
		restores: column.integer("restores").default(0).notNull(),
		balanceSequence: column.bigint("balance_sequence").notNull(),
		expiresAt: column.timestamptz("expires_at"),
		expiryDueAt: column.timestamptz("expiry_due_at"),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		customerMeterCreditRemaindersCreditUnique: unique(
			"customer_meter_credit_remainders_credit_idx",
		).on(table.customerMeterCreditId),
		customerMeterCreditRemaindersCustomerMeterIdx: index(
			"customer_meter_credit_remainders_customer_meter_idx",
		).on(table.customerId, table.meterId, table.remaining),
		customerMeterCreditRemaindersExpiryDueIdx: index(
			"customer_meter_credit_remainders_expiry_due_idx",
		).on(table.testClockId, table.expiryDueAt),
		customerMeterCreditRemaindersRemainingCheck: nonNegative(
			"customer_meter_credit_remainders_remaining_check",
			table.remaining,
		),
		customerMeterCreditRemaindersRevokedCheck: nonNegative(
			"customer_meter_credit_remainders_revoked_check",
			table.revoked,
		),
		customerMeterCreditRemaindersRestoresCheck: nonNegative(
			"customer_meter_credit_remainders_restores_check",
			table.restores,
		),
		customerMeterCreditRemaindersCreditFk: foreignKey(
			"customer_meter_credit_remainders_credit_fk",
		)
			.columns(table.customerMeterCreditId)
			.references((schema) => schema.customerMeterCreditSchema!.id!)
			.onDelete("restrict"),
		customerMeterCreditRemaindersCustomerFk: foreignKey(
			"customer_meter_credit_remainders_customer_fk",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
		customerMeterCreditRemaindersMeterFk: foreignKey(
			"customer_meter_credit_remainders_meter_fk",
		)
			.columns(table.meterId)
			.references((schema) => schema.meterSchema!.id!)
			.onDelete("restrict"),
		customerMeterCreditRemaindersTestClockFk: foreignKey(
			"customer_meter_credit_remainders_test_clock_fk",
		)
			.columns(table.testClockId)
			.references((schema) => schema.testClockSchema!.id!)
			.onDelete("restrict"),
		customerMeterCreditRemaindersUndeletable: undeletable(),
	}),
);
