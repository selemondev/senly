/**
 * Version snapshot: 2026-08-27
 * Table: customer_meter_credit_balances
 *
 * Source of truth for `customerMeterCreditBalanceSchema` at the pre-production 2026-08-27 baseline.
 */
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
		available: column.integer("available").default(0).notNull(),
		updatedAt: column.timestamptz("updated_at").notNull().runtimeOnUpdateNow(),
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
