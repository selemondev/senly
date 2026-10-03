import { column, defineTable, unique } from "@senly/schema";

export const projects = defineTable(
	"projects",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		name: column.string("name", { length: 120 }).notNull(),
		seats: column.integer("seats").notNull().default(1),
		createdAt: column.timestamptz("created_at").notNull().defaultNow(),
	},
	(table) => [unique("projects_name_key").on(table.name)],
);
