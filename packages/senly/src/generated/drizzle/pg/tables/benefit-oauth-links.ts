/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash benefit_oauth_links: sha256:f3bfbfbe2201bbc9 */

import {
	foreignKey,
	index,
	jsonb,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { benefitOauthProvider } from "../enums";
import { customerSchema } from "./customers";

export const benefitOauthLinkSchema: any = pgTable(
	"benefit_oauth_links",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		customerId: uuid("customer_id").notNull(),
		provider: benefitOauthProvider("provider").notNull(),
		externalId: varchar("external_id", { length: 255 }).notNull(),
		externalUsername: varchar("external_username", { length: 255 }),
		accessToken: text("access_token"),
		refreshToken: text("refresh_token"),
		scopes: text("scopes"),
		expiresAt: timestamp("expires_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		metadata: jsonb("metadata"),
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
			name: "benefit_oauth_links_customer_id_customers_id_fk_0",
		}).onDelete("restrict"),
		index("benefit_oauth_links_customer_idx").on(table.customerId),
		uniqueIndex("benefit_oauth_links_customer_provider_idx").on(
			table.customerId,
			table.provider,
		),
	],
);
