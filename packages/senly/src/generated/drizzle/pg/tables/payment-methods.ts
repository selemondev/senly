/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash payment_methods: sha256:eb95deb51994ec12 */

import { sql } from "drizzle-orm";
import {
	boolean,
	foreignKey,
	index,
	jsonb,
	pgTable,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { customerSchema } from "./customers";

export const paymentMethodSchema: any = pgTable(
	"payment_methods",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		customerId: uuid("customer_id"),
		paymentProvider: varchar("payment_provider", { length: 50 }).notNull(),
		payerType: varchar("payer_type", { length: 32 }).notNull(),
		payerIdentifier: varchar("payer_identifier", { length: 255 }).notNull(),
		payerHash: varchar("payer_hash", { length: 64 }),
		isDefault: boolean("is_default").notNull().default(false),
		lastUsedAt: timestamp("last_used_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		metadata: jsonb("metadata"),
		deleted: boolean("deleted").notNull().default(false),
		deletedAt: timestamp("deleted_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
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
		})
			.notNull()
			.defaultNow(),
	},
	(table) => [
		foreignKey({
			columns: [table.customerId],
			foreignColumns: [customerSchema.id],
			name: "payment_methods_customer_id_customers_id_fk_0",
		}).onDelete("restrict"),
		index("payment_method_customer_active_idx").on(
			table.customerId,
			table.deleted,
		),
		index("payment_method_customer_default_idx").on(
			table.customerId,
			table.isDefault,
			table.deleted,
		),
		uniqueIndex("payment_method_customer_payer_idx")
			.on(table.customerId, table.payerType, table.payerIdentifier)
			.where(sql.raw('"deleted" = false')),
		uniqueIndex("payment_method_single_default_idx")
			.on(table.customerId)
			.where(sql.raw('("is_default" = true) AND ("deleted" = false)')),
	],
);
