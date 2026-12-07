/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash benefit_grants: sha256:1f411cbd26e66f19 */

import { sql } from "drizzle-orm";
import {
	check,
	foreignKey,
	index,
	jsonb,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { benefitGrantStatus } from "../enums";
import { benefitSchema } from "./benefits";
import { customerSchema } from "./customers";
import { paymentIntentSchema } from "./invoices__payment-intents";
import { subscriptionSchema } from "./subscriptions";

export const benefitGrantSchema: any = pgTable(
	"benefit_grants",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		benefitId: uuid("benefit_id").notNull(),
		customerId: uuid("customer_id").notNull(),
		subscriptionId: uuid("subscription_id"),
		paymentIntentId: uuid("payment_intent_id"),
		subscriptionSeatId: uuid("subscription_seat_id"),
		status: benefitGrantStatus("status").notNull().default("PENDING"),
		grantedAt: timestamp("granted_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		revokedAt: timestamp("revoked_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		expiresAt: timestamp("expires_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		properties: jsonb("properties").notNull().default({}),
		error: text("error"),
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
			columns: [table.benefitId],
			foreignColumns: [benefitSchema.id],
			name: "benefit_grants_benefit_id_benefits_id_fk_0",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.customerId],
			foreignColumns: [customerSchema.id],
			name: "benefit_grants_customer_id_customers_id_fk_1",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.subscriptionId],
			foreignColumns: [subscriptionSchema.id],
			name: "benefit_grants_subscription_id_subscriptions_id_fk_2",
		}).onDelete("set null"),
		foreignKey({
			columns: [table.paymentIntentId],
			foreignColumns: [paymentIntentSchema.id],
			name: "benefit_grants_payment_intent_id_payment_intents_id_fk_3",
		}).onDelete("set null"),
		index("benefit_grants_customer_status_idx").on(
			table.customerId,
			table.status,
		),
		index("benefit_grants_benefit_idx").on(table.benefitId),
		index("benefit_grants_subscription_idx").on(table.subscriptionId),
		index("benefit_grants_payment_intent_idx").on(table.paymentIntentId),
		index("benefit_grants_expires_idx").on(table.expiresAt),
		index("benefit_grants_subscription_seat_idx").on(table.subscriptionSeatId),
		uniqueIndex("benefit_grants_subscription_scoped_idx")
			.on(table.benefitId, table.customerId, table.subscriptionId)
			.where(
				sql.raw(
					'("subscription_id" IS NOT NULL) AND ("subscription_seat_id" IS NULL)',
				),
			),
		uniqueIndex("benefit_grants_seat_scoped_idx")
			.on(table.benefitId, table.subscriptionSeatId)
			.where(sql.raw('"subscription_seat_id" IS NOT NULL')),
		uniqueIndex("benefit_grants_payment_scoped_idx")
			.on(table.benefitId, table.customerId, table.paymentIntentId)
			.where(sql.raw('"subscription_id" IS NULL')),
		uniqueIndex("benefit_grants_manual_scoped_idx")
			.on(table.benefitId, table.customerId)
			.where(
				sql.raw(
					'("subscription_id" IS NULL) AND ("payment_intent_id" IS NULL)',
				),
			),
		check(
			"benefit_grants_granted_at_check",
			sql.raw(
				'(("status" = \'GRANTED\') != true) OR (("granted_at" IS NOT NULL))',
			),
		),
		check(
			"benefit_grants_revoked_at_check",
			sql.raw(
				'(("status" = \'REVOKED\') != true) OR (("revoked_at" IS NOT NULL))',
			),
		),
	],
);
