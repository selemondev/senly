/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */

import { sql } from "drizzle-orm";
import {
	check,
	jsonb,
	pgTable,
	text,
	timestamp,
	uuid,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { testClockStatus } from "../enums";

export const testClockSchema = pgTable(
	"test_clocks",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		name: text("name").notNull(),
		frozenTime: timestamp("frozen_time", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}).notNull(),
		status: testClockStatus("status").notNull().default("READY"),
		advanceTarget: timestamp("advance_target", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		failure: jsonb("failure"),
		outcomeQueue: jsonb("outcome_queue").notNull(),
		simulatedResults: jsonb("simulated_results").notNull(),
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
		check(
			"test_clocks_advance_target_check",
			sql.raw(
				'(("status" = \'ADVANCING\') != true) OR (("advance_target" IS NOT NULL))',
			),
		),
		check(
			"test_clocks_failure_check",
			sql.raw('(("status" = \'FAILED\') != true) OR (("failure" IS NOT NULL))'),
		),
	],
);
