import { defineLifecycle } from "../lifecycle";
import type {
	MigrationStepEvent,
	MigrationStepState,
} from "./migration_step.machine";
import { migrationStepMachine } from "./migration_step.machine";

export const migrationStepLifecycle = defineLifecycle<
	MigrationStepState,
	MigrationStepEvent
>({
	machine: migrationStepMachine,
	name: "migration step",
	subject: "a migration step",
});

/** Reads a migration step's state from whether `senly_migrations` holds its id and whether this run is inside it. */
export const stateOfMigrationStep = (step: {
	recorded: boolean;
	running: boolean;
}): MigrationStepState =>
	step.recorded ? "applied" : step.running ? "running" : "pending";

export const transitionMigrationStep = migrationStepLifecycle.transition;

export const canTransitionMigrationStep = migrationStepLifecycle.can;
