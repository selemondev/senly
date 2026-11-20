import type { MigrationStep } from "../step";
import { paymentAttemptsBackfill } from "./2026-11-20-01-payment-attempts-backfill";

export const MIGRATION_STEPS: readonly MigrationStep[] = [
	paymentAttemptsBackfill,
];
