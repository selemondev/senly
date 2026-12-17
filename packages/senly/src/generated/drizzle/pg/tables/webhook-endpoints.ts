/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash webhook_endpoints: sha256:fe6f493a34108299 */

import { sql } from "drizzle-orm";
import {
	boolean,
	check,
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
import { uuidv7 } from "uuidv7";

import { webhookEndpointDisabledReason, webhookEventShape } from "../enums";

export const webHookEndpointSchema: any = pgTable(
	"webhook_endpoints",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		url: varchar("url", { length: 600 }).notNull(),
		description: text("description"),
		enabledEvents: jsonb("enabled_events").notNull(),
		isActive: boolean("is_active").notNull().default(true),
		eventShape: webhookEventShape("event_shape").notNull().default("snapshot"),
		apiVersion: varchar("api_version", { length: 20 }).notNull(),
		secretSealed: text("secret_sealed").notNull(),
		previousSecretSealed: text("previous_secret_sealed"),
		previousSecretExpiresAt: timestamp("previous_secret_expires_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		disabledReason: webhookEndpointDisabledReason("disabled_reason"),
		disabledAt: timestamp("disabled_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		failingSince: timestamp("failing_since", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		consecutiveFailures: integer("consecutive_failures").notNull().default(0),
		throttledUntil: timestamp("throttled_until", {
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
		index("webhook_endpoint_active_idx").on(table.isActive, table.deleted),
		uniqueIndex("webhook_endpoint_url_idx")
			.on(table.url)
			.where(sql.raw('"deleted" = false')),
		check(
			"webhook_endpoint_consecutive_failures_check",
			sql.raw('"consecutive_failures" >= 0'),
		),
		check(
			"webhook_endpoint_url_format_check",
			sql.raw("\"url\" LIKE 'https://%'"),
		),
	],
);
