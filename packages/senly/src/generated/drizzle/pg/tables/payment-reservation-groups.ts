/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */

import { pgTable, timestamp, uuid, varchar } from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { pgStringNumeric } from "@/core/db/runtime/decimal";

export const paymentReservationGroupSchema: any = pgTable(
	"payment_reservation_groups",
	{
		id: uuid("id")
			.notNull()
			.$defaultFn(() => uuidv7())
			.unique(),
		provider: varchar("provider", { length: 64 }).primaryKey(),
		network: varchar("network", { length: 64 }).primaryKey(),
		account: varchar("account", { length: 128 }).primaryKey(),
		assetId: varchar("asset_id", { length: 128 }).primaryKey(),
		stepAmount: pgStringNumeric("payment_reservation_groups", "step_amount", {
			precision: 38,
			scale: 0,
		}).primaryKey(),
		createdAt: timestamp("created_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		})
			.notNull()
			.defaultNow(),
	},
);
