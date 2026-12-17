/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash benefit_fulfillments: sha256:4c2e3760791235d3 */

import { sql } from "drizzle-orm";
import {
	check,
	foreignKey,
	index,
	integer,
	jsonb,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { benefitFulfillmentProvider, benefitFulfillmentStatus } from "../enums";
import { benefitGrantSchema } from "./benefit-grants";

export const benefitFulfillmentSchema: any = pgTable(
	"benefit_fulfillments",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		benefitGrantId: uuid("benefit_grant_id").notNull(),
		provider: benefitFulfillmentProvider("provider").notNull(),
		status: benefitFulfillmentStatus("status").notNull().default("PENDING"),
		externalRef: text("external_ref"),
		attempts: integer("attempts").notNull().default(0),
		lastError: text("last_error"),
		deliveredAt: timestamp("delivered_at", {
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
			columns: [table.benefitGrantId],
			foreignColumns: [benefitGrantSchema.id],
			name: "benefit_fulfillments_benefit_grant_id_benefit_grants_id_fk_0",
		}).onDelete("restrict"),
		index("benefit_fulfillments_grant_idx").on(table.benefitGrantId),
		index("benefit_fulfillments_status_idx").on(table.status),
		uniqueIndex("benefit_fulfillments_grant_provider_idx").on(
			table.benefitGrantId,
			table.provider,
		),
		check("benefit_fulfillments_attempts_check", sql.raw('"attempts" >= 0')),
		check(
			"benefit_fulfillments_delivered_at_check",
			sql.raw(
				'(("status" = \'DELIVERED\') != true) OR (("delivered_at" IS NOT NULL))',
			),
		),
	],
);
