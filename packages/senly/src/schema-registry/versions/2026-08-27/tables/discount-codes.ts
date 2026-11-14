import { column, defineTable, foreignKey, index, unique } from "@senly/schema";

export const discountCodeSchema = defineTable(
	"discount_codes",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		discountId: column.uuid("discount_id").notNull(),
		code: column.string("code", { length: 50 }).notNull(),
		normalizedCode: column.string("normalized_code", { length: 50 }).notNull(),
		maxUses: column.integer("max_uses").default(1).notNull(),
		customerId: column.uuid("customer_id"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		discountCodesNormalizedCodeIdxUnique: unique(
			"discount_codes_normalized_code_idx",
		).on(table.normalizedCode),
		discountCodesDiscountIdxIndex: index("discount_codes_discount_idx").on(
			table.discountId,
		),
		discountCodesDiscountFk: foreignKey("discount_codes_discount_fk")
			.columns(table.discountId)
			.references((schema) => schema.discountSchema!.id!)
			.onDelete("restrict"),
		discountCodesCustomerFk: foreignKey("discount_codes_customer_fk")
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
	}),
);
