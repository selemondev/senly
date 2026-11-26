import { column, defineTable, nonNegative } from "@senly/schema";

export const eventObjectSequenceSchema = defineTable(
	"event_object_sequences",
	{
		objectType: column.string("object_type", { length: 50 }).primaryKey(),
		objectId: column.string("object_id", { length: 255 }).primaryKey(),
		lastSequence: column.integer("last_sequence").default(0).notNull(),
	},
	(table) => ({
		eventObjectSequencesLastSequenceCheck: nonNegative(
			"event_object_sequences_last_sequence_check",
			table.lastSequence,
		),
	}),
);
