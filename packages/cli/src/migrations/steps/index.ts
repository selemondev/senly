import type { MigrationStep } from "../step";
import { providerLedgerAccounts } from "./2026-11-22-01-provider-ledger-accounts";
import { paymentIntentProgressFold } from "./2026-11-22-02-payment-intent-progress-fold";

export const MIGRATION_STEPS: readonly MigrationStep[] = [
	providerLedgerAccounts,
	paymentIntentProgressFold,
];
