/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash discount_products: sha256:858b2ed4aaf61053 */

import {
	bigint,
	foreignKey,
	pgTable,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";

import { discountSchema } from "./discounts";
import { productSchema } from "./prices__products";

export const discountProductSchema: any = pgTable(
	"discount_products",
	{
		id: bigint("id", { mode: "number" }).primaryKey().notNull(),
		discountId: uuid("discount_id").notNull(),
		productId: uuid("product_id").notNull(),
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
			columns: [table.discountId],
			foreignColumns: [discountSchema.id],
			name: "discount_products_discount_id_discounts_id_fk_0",
		}).onDelete("cascade"),
		foreignKey({
			columns: [table.productId],
			foreignColumns: [productSchema.id],
			name: "discount_products_product_id_products_id_fk_1",
		}).onDelete("cascade"),
		uniqueIndex("discount_products_discount_product_idx").on(
			table.discountId,
			table.productId,
		),
	],
);
