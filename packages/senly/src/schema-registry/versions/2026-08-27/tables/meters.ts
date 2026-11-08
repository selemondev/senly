import {
	and,
	check,
	column,
	defineTable,
	index,
	or,
	unique,
} from "@senly/schema";

export const meterSchema = defineTable(
	"meters",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		name: column.string("name", { length: 255 }).notNull(),
		slug: column.string("slug", { length: 255 }).notNull(),
		eventName: column.string("event_name", { length: 255 }).notNull(),
		filter: column.json("filter"),
		aggregation: column
			.enum(
				"aggregation",
				[
					"COUNT",
					"SUM",
					"MAX",
					"LAST_DURING_PERIOD",
					"LAST_EVER",
					"UNIQUE_COUNT",
					"MIN",
					"AVG",
				] as const,
				{ enumName: "usage_aggregation_type" },
			)
			.notNull(),
		aggregationProperty: column.string("aggregation_property", { length: 255 }),
		active: column.boolean("active").default(true).notNull(),
		metadata: column.json("metadata"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		rollupsReadyAt: column.timestamptz("rollups_ready_at"),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		metersEventNameIdxIndex: index("meters_event_name_idx").on(table.eventName),
		metersActiveIdxIndex: index("meters_active_idx").on(table.active),
		metersSlugIdxUnique: unique("meters_slug_idx").on(table.slug),
		metersAggregationPropertyCheck: check(
			"meters_aggregation_property_check",
			or(
				and(table.aggregation.eq("COUNT"), table.aggregationProperty.isNull()),
				and(
					table.aggregation.ne("COUNT"),
					table.aggregationProperty.isNotNull(),
				),
			),
		),
	}),
);
