import { check, column, defineTable } from "@senly/schema";

export const payoutLimitLockSchema = defineTable(
	"payout_limit_locks",
	{
		currency: column.string("currency", { length: 3 }).primaryKey(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		payoutLimitLocksCurrencyCheck: check(
			"payout_limit_locks_currency_check",
			table.currency.matches("^[A-Z]{3}$"),
		),
	}),
);
