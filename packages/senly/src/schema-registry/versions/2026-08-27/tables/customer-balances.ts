import {
	check,
	column,
	defineTable,
	foreignKey,
	nonNegative,
} from "@senly/schema";

export const customerBalanceSchema = defineTable(
	"customer_balances",
	{
		customerId: column.uuid("customer_id").primaryKey(),
		currency: column.string("currency", { length: 3 }).primaryKey(),
		balance: column.bigint("balance").default(0n).notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		customerBalancesCurrencyCheck: check(
			"customer_balances_currency_check",
			table.currency.matches("^[A-Z]{3}$"),
		),
		customerBalancesBalanceCheck: nonNegative(
			"customer_balances_balance_check",
			table.balance,
		),
		customerBalancesCustomerFk: foreignKey("customer_balances_customer_fk")
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
	}),
);
