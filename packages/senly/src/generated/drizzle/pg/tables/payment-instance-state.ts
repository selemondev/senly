/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */

import { sql } from "drizzle-orm";
import { boolean, check, pgTable, timestamp } from "drizzle-orm/pg-core";

import { paymentInstanceMode } from "../enums";

export const paymentInstanceStateSchema: any = pgTable(
	"payment_instance_state",
	{
		singleton: boolean("singleton").primaryKey().notNull().default(true),
		mode: paymentInstanceMode("mode").notNull(),
		setAt: timestamp("set_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		})
			.notNull()
			.defaultNow(),
	},
	(table) => [
		check(
			"payment_instance_state_singleton_check",
			sql.raw('"singleton" = true'),
		),
	],
);
