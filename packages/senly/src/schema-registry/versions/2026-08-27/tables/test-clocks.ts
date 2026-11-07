import { column, defineTable, requiredWhen } from "@senly/schema";

export const testClockSchema = defineTable(
	"test_clocks",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		name: column.text("name").notNull(),
		frozenTime: column.timestamptz("frozen_time").notNull(),
		status: column
			.enum("status", ["READY", "ADVANCING", "FAILED"] as const, {
				enumName: "test_clock_status",
			})
			.default("READY")
			.notNull(),
		advanceTarget: column.timestamptz("advance_target"),
		failure: column.json("failure"),
		outcomeQueue: column.json("outcome_queue").notNull(),
		simulatedResults: column.json("simulated_results").notNull(),
		deletedAt: column.timestamptz("deleted_at"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		testClocksAdvanceTargetCheck: requiredWhen(
			"test_clocks_advance_target_check",
			{ when: table.status.eq("ADVANCING"), require: table.advanceTarget },
		),
		testClocksFailureCheck: requiredWhen("test_clocks_failure_check", {
			when: table.status.eq("FAILED"),
			require: table.failure,
		}),
	}),
);
