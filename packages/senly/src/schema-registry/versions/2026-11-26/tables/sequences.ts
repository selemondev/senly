import { column, defineTable, nonNegative } from "@senly/schema";

export const sequenceSchema = defineTable(
	"sequences",
	{
		scope: column.string("scope", { length: 64 }).primaryKey(),
		key: column.string("key", { length: 255 }).primaryKey(),
		lastValue: column.integer("last_value").default(0).notNull(),
	},
	(table) => ({
		sequencesLastValueCheck: nonNegative(
			"sequences_last_value_check",
			table.lastValue,
		),
	}),
);
