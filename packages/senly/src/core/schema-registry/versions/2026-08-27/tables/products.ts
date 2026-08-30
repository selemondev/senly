/**
 * Version snapshot: 2026-08-27
 * Table: products
 *
 * Source of truth for `productSchema` at the pre-production 2026-08-27 baseline.
 */
import { column, defineTable, foreignKey, unique } from "@senly/schema";

export const productSchema = defineTable(
	"products",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		name: column.string("name", { length: 255 }).notNull(),
		normalizedName: column.string("normalized_name", { length: 255 }).notNull(),
		description: column.text("description"),
		type: column.enum("type", ["good", "service"] as const, {
			enumName: "product_type",
		}),
		images: column.json("images").$type<string[]>().default([]).notNull(),
		marketingFeatures: column.json("marketing_features"),
		packageDimensions: column.json("package_dimensions"),
		shippable: column.boolean("shippable").default(false).notNull(),
		url: column.text("url"),
		active: column.boolean("active").default(true).notNull(),
		metadata: column.json("metadata"),
		deleted: column.boolean("deleted").default(false).notNull(),
		defaultPriceId: column.uuid("default_price_id"),
		tax: column.integer("tax").default(0).notNull(),
		deletedAt: column.timestamptz("deleted_at"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column.timestamptz("updated_at").notNull().runtimeOnUpdateNow(),
	},
	(table) => ({
		productNameUniqueIdxUnique: unique("product_name_unique_idx")
			.on(table.normalizedName)
			.when(table.deleted.eq(false)),
		productsDefaultPriceIdPricesIdFk0ForeignKey: foreignKey(
			"products_default_price_id_prices_id_fk_0",
		)
			.columns(table.defaultPriceId)
			.references((schema) => schema.priceSchema!.id!)
			.onDelete("set_null"),
	}),
);
