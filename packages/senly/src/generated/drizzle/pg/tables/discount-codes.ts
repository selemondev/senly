/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */

import {
	foreignKey,
	index,
	integer,
	pgTable,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { customerSchema } from "./customers";
import { discountSchema } from "./discounts";

export const discountCodeSchema: any = pgTable(
	"discount_codes",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		discountId: uuid("discount_id").notNull(),
		code: varchar("code", { length: 50 }).notNull(),
		normalizedCode: varchar("normalized_code", { length: 50 }).notNull(),
		maxUses: integer("max_uses").notNull().default(1),
		customerId: uuid("customer_id"),
		createdAt: timestamp("created_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		})
			.notNull()
			.defaultNow(),
		updatedAt: timestamp("updated_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}).notNull(),
	},
	(table) => [
		foreignKey({
			columns: [table.discountId],
			foreignColumns: [discountSchema.id],
			name: "discount_codes_discount_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.customerId],
			foreignColumns: [customerSchema.id],
			name: "discount_codes_customer_fk",
		}).onDelete("restrict"),
		uniqueIndex("discount_codes_normalized_code_idx").on(table.normalizedCode),
		index("discount_codes_discount_idx").on(table.discountId),
	],
);
