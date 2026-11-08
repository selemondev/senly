import { column, defineTable, nonNegative, unique } from "@senly/schema";

export const invoiceNumberSequenceSchema = defineTable(
	"invoice_number_sequences",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		prefix: column.string("prefix", { length: 20 }).notNull(),
		lastValue: column.integer("last_value").default(0).notNull(),
	},
	(table) => ({
		invoiceNumberSequencesPrefixUnique: unique(
			"invoice_number_sequences_prefix_idx",
		).on(table.prefix),
		invoiceNumberSequencesLastValueCheck: nonNegative(
			"invoice_number_sequences_last_value_check",
			table.lastValue,
		),
	}),
);
