/* Generated from Senly schema version 2026-11-26. DO NOT EDIT. */
/* eslint-disable */

import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	pgTable,
	timestamp,
	varchar,
} from "drizzle-orm/pg-core";

export const providerNetworkHealthSchema: any = pgTable(
	"provider_network_health",
	{
		provider: varchar("provider", { length: 64 }).primaryKey().notNull(),
		network: varchar("network", { length: 64 }).primaryKey().notNull(),
		status: varchar("status", { length: 16 }).notNull(),
		code: varchar("code", { length: 128 }),
		holdSettlement: boolean("hold_settlement").notNull().default(false),
		checkedAt: timestamp("checked_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}).notNull(),
		healthySince: timestamp("healthy_since", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		outageStartedAt: timestamp("outage_started_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		updatedAt: timestamp("updated_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		})
			.notNull()
			.defaultNow(),
	},
	() => [
		check(
			"provider_network_health_status_check",
			sql.raw("\"status\" in ('healthy', 'unhealthy')"),
		),
	],
);
