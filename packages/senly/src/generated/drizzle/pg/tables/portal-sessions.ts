/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */

import {
	foreignKey,
	index,
	pgTable,
	timestamp,
	uuid,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { portalSessionKind } from "../enums";
import { customerSchema } from "./customers";

export const portalSessionSchema: any = pgTable(
	"portal_sessions",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		kind: portalSessionKind("kind").notNull(),
		customerId: uuid("customer_id").notNull(),
		expiresAt: timestamp("expires_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}).notNull(),
		revokedAt: timestamp("revoked_at", {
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
			name: "portal_sessions_customer_id_customers_id_fk_0",
		}).onDelete("restrict"),
		index("portal_sessions_customer_idx").on(
			table.customerId,
			table.kind,
			table.createdAt,
		),
	],
);
