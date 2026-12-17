/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash license_keys: sha256:12b2d04bf68a0781 */

import { sql } from "drizzle-orm";
import {
	boolean,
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
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { licenseKeyStatus } from "../enums";
import { benefitGrantSchema } from "./benefit-grants";
import { customerSchema } from "./customers";

export const licenseKeySchema: any = pgTable(
	"license_keys",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		benefitGrantId: uuid("benefit_grant_id").notNull(),
		customerId: uuid("customer_id").notNull(),
		key: varchar("key", { length: 255 }).notNull(),
		displayKey: varchar("display_key", { length: 64 }).notNull(),
		keySealed: text("key_sealed"),
		status: licenseKeyStatus("status").notNull().default("GRANTED"),
		limitActivations: integer("limit_activations"),
		usage: integer("usage").notNull().default(0),
		limitUsage: integer("limit_usage"),
		validations: integer("validations").notNull().default(0),
		lastValidatedAt: timestamp("last_validated_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		expiresAt: timestamp("expires_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		metadata: jsonb("metadata"),
		revokedByGrant: boolean("revoked_by_grant").notNull().default(false),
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
			name: "license_keys_benefit_grant_id_benefit_grants_id_fk_0",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.customerId],
			foreignColumns: [customerSchema.id],
			name: "license_keys_customer_id_customers_id_fk_1",
		}).onDelete("restrict"),
		index("license_keys_customer_idx").on(table.customerId),
		index("license_keys_benefit_grant_idx").on(table.benefitGrantId),
		uniqueIndex("license_keys_key_idx").on(table.key),
		check(
			"license_keys_limit_activations_check",
			sql.raw('("limit_activations" IS NULL) OR ("limit_activations" > 0)'),
		),
		check("license_keys_usage_check", sql.raw('"usage" >= 0')),
		check(
			"license_keys_limit_usage_check",
			sql.raw('("limit_usage" IS NULL) OR ("limit_usage" > 0)'),
		),
		check("license_keys_validations_check", sql.raw('"validations" >= 0')),
	],
);
