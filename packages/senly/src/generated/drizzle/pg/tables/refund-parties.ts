/* Generated from Senly schema version 2026-11-26. DO NOT EDIT. */
/* eslint-disable */

import {
	foreignKey,
	index,
	pgTable,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { refundSchema } from "./refunds";

export const refundPartySchema: any = pgTable(
	"refund_parties",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		refundId: uuid("refund_id").notNull(),
		role: varchar("role", { length: 32 }).notNull(),
		payerType: varchar("payer_type", { length: 32 }).notNull(),
		payerIdentifier: varchar("payer_identifier", { length: 255 }).notNull(),
		payerHash: varchar("payer_hash", { length: 64 }),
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
			columns: [table.refundId],
			foreignColumns: [refundSchema.id],
			name: "refund_parties_refund_id_fk",
		}).onDelete("restrict"),
		index("refund_parties_refund_idx").on(table.refundId),
		uniqueIndex("refund_parties_refund_role_idx").on(
			table.refundId,
			table.role,
		),
		index("refund_parties_payer_type_idx").on(table.payerType, table.createdAt),
	],
);
