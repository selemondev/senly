/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */

import { pgTable, timestamp, varchar } from "drizzle-orm/pg-core";

export const providerNetworkAccountSchema: any = pgTable(
	"provider_network_accounts",
	{
		provider: varchar("provider", { length: 64 }).primaryKey().notNull(),
		network: varchar("network", { length: 64 }).primaryKey().notNull(),
		account: varchar("account", { length: 128 }).notNull(),
		acceptedAt: timestamp("accepted_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		})
			.notNull()
			.defaultNow(),
		acceptedBy: varchar("accepted_by", { length: 64 }),
	},
);
