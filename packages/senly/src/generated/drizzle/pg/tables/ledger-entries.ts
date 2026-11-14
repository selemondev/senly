/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash ledger_entries: sha256:ac837189a5f4083a */

import { sql } from "drizzle-orm";
import {
	bigint,
	check,
	foreignKey,
	index,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { currencyType, ledgerAccount, ledgerDirection } from "../enums";
import { transactionSchema } from "./transactions";

export const ledgerEntrySchema: any = pgTable(
	"ledger_entries",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		entryGroupId: uuid("entry_group_id").notNull(),
		account: ledgerAccount("account").notNull(),
		direction: ledgerDirection("direction").notNull(),
		amount: bigint("amount", { mode: "number" }).notNull(),
		currency: currencyType("currency").notNull().default("KES"),
		sourceType: varchar("source_type", { length: 50 }).notNull(),
		sourceId: varchar("source_id", { length: 255 }).notNull(),
		transactionId: uuid("transaction_id"),
		description: text("description"),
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
			columns: [table.transactionId],
			foreignColumns: [transactionSchema.id],
			name: "ledger_entries_transaction_id_transactions_id_fk_0",
		}).onDelete("restrict"),
		index("ledger_entries_entry_group_idx").on(table.entryGroupId),
		index("ledger_entries_account_idx").on(table.account, table.createdAt),
		index("ledger_entries_source_idx").on(table.sourceType, table.sourceId),
		uniqueIndex("ledger_entries_source_clearing_idx")
			.on(table.sourceType, table.sourceId)
			.where(sql.raw("\"account\" = 'MPESA_CLEARING'")),
		uniqueIndex("ledger_entries_source_b2c_utility_idx")
			.on(table.sourceType, table.sourceId)
			.where(sql.raw("\"account\" = 'MPESA_B2C_UTILITY'")),
		check("ledger_entries_amount_check", sql.raw('"amount" > 0')),
	],
);
