/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash product_benefits: sha256:6f5a9de42024be72 */

import {
	bigint,
	foreignKey,
	pgTable,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";

import { benefitSchema } from "./benefits";
import { productSchema } from "./prices__products";

export const productBenefitSchema: any = pgTable(
	"product_benefits",
	{
		id: bigint("id", { mode: "number" }).primaryKey().notNull(),
		productId: uuid("product_id").notNull(),
		benefitId: uuid("benefit_id").notNull(),
		createdAt: timestamp("created_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		})
			.notNull()
			.defaultNow(),
	},
	(table) => [
		foreignKey({
			columns: [table.productId],
			foreignColumns: [productSchema.id],
			name: "product_benefits_product_id_products_id_fk_0",
		}).onDelete("cascade"),
		foreignKey({
			columns: [table.benefitId],
			foreignColumns: [benefitSchema.id],
			name: "product_benefits_benefit_id_benefits_id_fk_1",
		}).onDelete("restrict"),
		uniqueIndex("product_benefits_product_benefit_idx").on(
			table.productId,
			table.benefitId,
		),
	],
);
