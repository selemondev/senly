import type { MigrationStep } from "../step";
import { providerLedgerAccounts } from "./2026-11-22-01-provider-ledger-accounts";

export const MIGRATION_STEPS: readonly MigrationStep[] = [
	providerLedgerAccounts,
];
