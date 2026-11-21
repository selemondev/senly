import { describe, expect, it } from "vitest";

import type {
	MigrationStepEvent,
	MigrationStepState,
} from "../../src/migration_step/migration_step.machine.js";
import {
	stateOfMigrationStep,
	transitionMigrationStep,
} from "../../src/migration_step/migration_step.transition.machine.js";

const start: MigrationStepEvent = { type: "START", earlierPending: 0 };
const startOutOfOrder: MigrationStepEvent = {
	type: "START",
	earlierPending: 1,
};
const alreadyApplied: MigrationStepEvent = { type: "ALREADY_APPLIED" };
const finish: MigrationStepEvent = { type: "FINISH" };
const interrupt: MigrationStepEvent = { type: "INTERRUPT" };

describe("stateOfMigrationStep", () => {
	it.each([
		[true, false, "applied"],
		[true, true, "applied"],
		[false, true, "running"],
		[false, false, "pending"],
	] as const)(
		"reads recorded %s, running %s as %s",
		(recorded, running, state) => {
			expect(stateOfMigrationStep({ recorded, running })).toBe(state);
		},
	);
});

describe("migrationStepLifecycle", () => {
	it.each([
		["pending", "START", start, "running"],
		["pending", "START after a pending step", startOutOfOrder, null],
		["pending", "ALREADY_APPLIED", alreadyApplied, "applied"],
		["pending", "FINISH", finish, null],
		["pending", "INTERRUPT", interrupt, null],
		["running", "START", start, null],
		["running", "ALREADY_APPLIED", alreadyApplied, null],
		["running", "FINISH", finish, "applied"],
		["running", "INTERRUPT", interrupt, "pending"],
		["applied", "START", start, null],
		["applied", "ALREADY_APPLIED", alreadyApplied, null],
		["applied", "FINISH", finish, null],
		["applied", "INTERRUPT", interrupt, null],
	] as const)(
		"%s on %s gives %s",
		(state: MigrationStepState, _label, event, expected) => {
			if (expected === null) {
				expect(() => transitionMigrationStep(state, event)).toThrow(
					expect.objectContaining({ errorCode: "INVALID_STATUS_TRANSITION" }),
				);
			} else {
				expect(transitionMigrationStep(state, event)).toBe(expected);
			}
		},
	);
});
