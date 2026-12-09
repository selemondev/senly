import { setup } from "xstate";

interface MigrationStepMachineTypes {
	events?: MigrationStepEvent;
}

const migrationStepMachineTypes: MigrationStepMachineTypes = {};

export const migrationStepMachine = setup({
	types: migrationStepMachineTypes,
	guards: {
		earlierStepsApplied: ({ event }) =>
			event.type === "START" && event.earlierPending === 0,
	},
}).createMachine({
	id: "migration_step",
	initial: "pending",
	states: {
		pending: {
			on: {
				START: {
					target: "running",
					guard: "earlierStepsApplied",
					description:
						"senly migrate starts the step's statements after every earlier step is applied",
				},
				ALREADY_APPLIED: {
					target: "applied",
					description:
						"senly migrate finds the state the step creates already in the database and records the step",
				},
			},
		},
		running: {
			on: {
				FINISH: {
					target: "applied",
					description:
						"the step's last statement finishes and senly migrate records the step",
				},
				INTERRUPT: {
					target: "pending",
					description:
						"a statement fails or the run is killed; running senly migrate again finishes the step",
				},
			},
		},
		applied: {
			type: "final",
		},
	},
});

/** The state of one hand-written migration step: `applied` once its id is in `senly_migrations`. */
export type MigrationStepState = "pending" | "running" | "applied";

export type MigrationStepEvent =
	| { type: "START"; earlierPending: number }
	| { type: "ALREADY_APPLIED" }
	| { type: "FINISH" }
	| { type: "INTERRUPT" };
