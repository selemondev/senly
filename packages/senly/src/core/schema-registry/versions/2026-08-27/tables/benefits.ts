/**
 * Version snapshot: 2026-08-27
 * Table: benefits
 *
 * Source of truth for `benefitSchema` at the pre-production 2026-08-27 baseline.
 */
import { column, defineTable, index, unique } from "@senly/schema";

export const benefitSchema = defineTable(
	"benefits",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		type: column
			.enum(
				"type",
				[
					"CUSTOM",
					"CREDITS",
					"LICENSE_KEYS",
					"FEATURE_FLAG",
					"FILE_DOWNLOADS",
					"DISCORD",
					"GITHUB_REPOSITORY",
					"SLACK_CONNECT",
				] as const,
				{ enumName: "benefit_type" },
			)
			.notNull(),
		name: column.string("name", { length: 255 }).notNull(),
		slug: column.string("slug", { length: 255 }).notNull(),
		description: column.text("description"),
		properties: column.json("properties").default({}).notNull(),
		active: column.boolean("active").default(true).notNull(),
		metadata: column.json("metadata"),
		deleted: column.boolean("deleted").default(false).notNull(),
		deletedAt: column.timestamptz("deleted_at"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column.timestamptz("updated_at").notNull().runtimeOnUpdateNow(),
	},
	(table) => ({
		benefitsSlugIdxUnique: unique("benefits_slug_idx")
			.on(table.slug)
			.when(table.deleted.eq(false)),
		benefitsTypeActiveIdxIndex: index("benefits_type_active_idx").on(
			table.type,
			table.active,
		),
	}),
);
