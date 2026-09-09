/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash discount_customers: sha256:6b517850803f29c9 */

import {
	bigint,
	foreignKey,
	pgTable,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";

import { customerSchema } from "./customers";
import { discountSchema } from "./discounts";

export const discountCustomerSchema: any = pgTable(
	"discount_customers",
	{
		id: bigint("id", { mode: "number" }).primaryKey().notNull(),
		discountId: uuid("discount_id").notNull(),
		customerId: uuid("customer_id").notNull(),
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
			name: "discount_customers_discount_id_discounts_id_fk_0",
		}).onDelete("cascade"),
		foreignKey({
			columns: [table.customerId],
			foreignColumns: [customerSchema.id],
			name: "discount_customers_customer_id_customers_id_fk_1",
		}).onDelete("cascade"),
		uniqueIndex("discount_customers_discount_customer_idx").on(
			table.discountId,
			table.customerId,
		),
	],
);
