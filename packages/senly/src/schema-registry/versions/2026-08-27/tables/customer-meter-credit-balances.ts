import {
	column,
	defineTable,
	foreignKey,
	index,
	nonNegative,
	unique,
} from "@senly/schema";

export const customerMeterCreditBalanceSchema = defineTable(
	"customer_meter_credit_balances",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		customerId: column.uuid("customer_id").notNull(),
		meterId: column.uuid("meter_id").notNull(),
		available: column.bigint("available").default(0n).notNull(),
		sequence: column.bigint("sequence").default(0n).notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		customerMeterCreditBalancesCustomerMeterUnique: unique(
			"customer_meter_credit_balances_customer_meter_idx",
		).on(table.customerId, table.meterId),
		customerMeterCreditBalancesMeterIdx: index(
			"customer_meter_credit_balances_meter_idx",
		).on(table.meterId),
		customerMeterCreditBalancesAvailableCheck: nonNegative(
			"customer_meter_credit_balances_available_check",
			table.available,
		),
		customerMeterCreditBalancesCustomerFk: foreignKey(
			"customer_meter_credit_balances_customer_fk",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
		customerMeterCreditBalancesMeterFk: foreignKey(
			"customer_meter_credit_balances_meter_fk",
		)
			.columns(table.meterId)
			.references((schema) => schema.meterSchema!.id!)
			.onDelete("restrict"),
	}),
);
