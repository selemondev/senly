/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash entitlement_overrides: sha256:be80f542777b49d4 */

import { sql } from "drizzle-orm";
import {
	check,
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
import { subscriptionSchema } from "./subscriptions";

export const entitlementOverrideSchema: any = pgTable(
	"entitlement_overrides",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		subscriptionId: uuid("subscription_id").notNull(),
		customerId: uuid("customer_id").notNull(),
		entitlementKey: varchar("entitlement_key", { length: 255 }).notNull(),
		limitValue: integer("limit_value").notNull(),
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
			columns: [table.subscriptionId],
			foreignColumns: [subscriptionSchema.id],
			name: "entitlement_overrides_subscription_id_fk",
		}).onDelete("cascade"),
		foreignKey({
			columns: [table.customerId],
			foreignColumns: [customerSchema.id],
			name: "entitlement_overrides_customer_id_fk",
		}).onDelete("restrict"),
		index("entitlement_overrides_customer_idx").on(table.customerId),
		uniqueIndex("entitlement_overrides_subscription_key_idx").on(
			table.subscriptionId,
			table.entitlementKey,
		),
		check(
			"entitlement_overrides_limit_value_check",
			sql.raw('"limit_value" >= 0'),
		),
	],
);
