import type { MigrationStep } from "../step";
import { providerLedgerAccounts } from "./2026-11-22-01-provider-ledger-accounts";
import { paymentIntentProgressFold } from "./2026-11-22-02-payment-intent-progress-fold";
import { providerColumnNames } from "./2026-11-23-01-provider-column-names";
import { payerIdentifiers } from "./2026-11-23-02-payer-identifiers";

export const MIGRATION_STEPS: readonly MigrationStep[] = [
	providerLedgerAccounts,
	paymentIntentProgressFold,
	providerColumnNames,
	payerIdentifiers,
];
