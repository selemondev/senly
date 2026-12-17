import type { MigrationStep } from "../../src/migrations/step";
import { MIGRATION_STEPS } from "../../src/migrations/steps";

export const LOWERCASE_EMAILS_STEP: MigrationStep = {
	id: "2099-01-01-01-lowercase-customer-emails",
	position: "after_diff",
	tables: ["customers"],
	statements: () => [
		{
			sql: "update customers set email = lower(email) where email <> lower(email)",
		},
	],
	isApplied: async (query) =>
		Number(
			(
				await query(
					"select count(*) as total from customers where email <> lower(email)",
				)
			).rows[0]?.total,
		) === 0,
};

const shipped = [...MIGRATION_STEPS];

export const useMigrationSteps = (steps: readonly MigrationStep[]): void => {
	// SAFETY: the shipped list is a plain array; tests swap its entries and restore them with useShippedMigrationSteps.
	(MIGRATION_STEPS as MigrationStep[]).splice(0, Infinity, ...steps);
};

export const useShippedMigrationSteps = (): void => useMigrationSteps(shipped);
