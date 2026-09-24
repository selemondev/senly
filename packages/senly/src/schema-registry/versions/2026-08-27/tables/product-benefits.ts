/**
 * Version snapshot: 2026-08-27
 * Table: product_benefits
 *
 * Source of truth for `productBenefitSchema` at the pre-production 2026-08-27 baseline.
 */
import { column, defineTable, foreignKey, unique } from "@senly/schema";

export const productBenefitSchema = defineTable(
	"product_benefits",
	{
		id: column.bigint("id").primaryKey().autoIncrement(),
		productId: column.uuid("product_id").notNull(),
		benefitId: column.uuid("benefit_id").notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		productBenefitsProductBenefitIdxUnique: unique(
			"product_benefits_product_benefit_idx",
		).on(table.productId, table.benefitId),
		productBenefitsProductIdProductsIdFk0ForeignKey: foreignKey(
			"product_benefits_product_id_products_id_fk_0",
		)
			.columns(table.productId)
			.references((schema) => schema.productSchema!.id!)
			.onDelete("cascade"),
		productBenefitsBenefitIdBenefitsIdFk1ForeignKey: foreignKey(
			"product_benefits_benefit_id_benefits_id_fk_1",
		)
			.columns(table.benefitId)
			.references((schema) => schema.benefitSchema!.id!)
			.onDelete("restrict"),
	}),
);
