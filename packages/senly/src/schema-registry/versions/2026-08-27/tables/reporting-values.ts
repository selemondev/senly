import { check, column, defineTable, unique } from "@senly/schema";

export const REPORTING_OBJECT_TYPES = [
	"invoice",
	"credit_note",
	"payment_intent",
	"refund",
	"payout",
] as const;

export const reportingValueSchema = defineTable(
	"reporting_values",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		objectType: column
			.enum("object_type", REPORTING_OBJECT_TYPES, {
				enumName: "reporting_object_type",
			})
			.notNull(),
		objectId: column.uuid("object_id").notNull(),
		currency: column.string("currency", { length: 3 }).notNull(),
		amount: column.bigint("amount").notNull(),
		rate: column.string("rate", { length: 64 }).notNull(),
		source: column.string("source", { length: 255 }).notNull(),
		date: column.string("date", { length: 64 }).notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		reportingValuesObjectIdx: unique("reporting_values_object_idx").on(
			table.objectType,
			table.objectId,
		),
		reportingValuesCurrencyCheck: check(
			"reporting_values_currency_check",
			table.currency.matches("^[A-Z]{3}$"),
		),
	}),
);
