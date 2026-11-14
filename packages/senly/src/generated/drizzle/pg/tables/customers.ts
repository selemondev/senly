/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash customers: sha256:010855a240771f90 */

import { sql } from "drizzle-orm";
import {
	bigint,
	boolean,
	check,
	foreignKey,
	index,
	integer,
	jsonb,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";

import { testClockSchema } from "./test-clocks";

export const customerSchema: any = pgTable(
	"customers",
	{
		id: uuid("id").primaryKey().notNull(),
		paymentMethodId: text("payment_method_id"),
		phoneNumber: varchar("phone_number", { length: 20 }),
		firstName: varchar("first_name", { length: 255 }).notNull(),
		lastName: text("last_name"),
		email: varchar("email", { length: 255 }).notNull(),
		metadata: jsonb("metadata"),
		externalId: varchar("external_id", { length: 255 }),
		deleted: boolean("deleted").notNull().default(false),
		deletedAt: timestamp("deleted_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		testClockId: uuid("test_clock_id"),
		stateVersion: integer("state_version").notNull().default(0),
		balance: bigint("balance", { mode: "number" }).notNull().default(0),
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
		timeZone: varchar("time_zone", { length: 64 }),
		accountReference: varchar("account_reference", { length: 20 }),
	},
	(table) => [
		foreignKey({
			columns: [table.testClockId],
			foreignColumns: [testClockSchema.id],
			name: "customers_test_clock_id_test_clocks_id_fk_0",
		}).onDelete("restrict"),
		index("customer_first_name_idx").on(table.firstName),
		uniqueIndex("customer_phone_number_idx")
			.on(table.phoneNumber)
			.where(sql.raw('("phone_number" IS NOT NULL) AND ("deleted" = false)')),
		uniqueIndex("customer_account_reference_idx")
			.on(table.accountReference)
			.where(sql.raw('"account_reference" IS NOT NULL')),
		index("customer_email_idx").on(table.email),
		uniqueIndex("customer_external_id_idx")
			.on(table.externalId)
			.where(sql.raw('("external_id" IS NOT NULL) AND ("deleted" = false)')),
		check("customers_balance_check", sql.raw('"balance" >= 0')),
		index("customers_test_clock_idx").on(table.testClockId),
	],
);
