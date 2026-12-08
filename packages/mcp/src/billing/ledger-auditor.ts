export type LedgerDirection = "debit" | "credit";

export interface LedgerEntryRecord {
	readonly id?: string;
	readonly journalEntryId?: string;
	readonly transactionId?: string;
	readonly accountId?: string;
	readonly direction: LedgerDirection;
	readonly amountMinorUnits: number;
	readonly currency: string;
}

export interface CurrencyLedgerAuditSummary {
	readonly currency: string;
	readonly entryCount: number;
	readonly totalDebitsMinorUnits: number;
	readonly totalCreditsMinorUnits: number;
	readonly netImbalanceMinorUnits: number;
	readonly isBalanced: boolean;
}

export interface UnbalancedJournalIssue {
	readonly journalId: string;
	readonly currency: string;
	readonly debitsMinorUnits: number;
	readonly creditsMinorUnits: number;
	readonly netImbalanceMinorUnits: number;
}

export interface LedgerValidationError {
	readonly entryIndex: number;
	readonly entryId?: string;
	readonly reason: string;
}

export interface LedgerAuditReport {
	readonly totalEntriesAudited: number;
	readonly isBalancedAcrossAllCurrencies: boolean;
	readonly currencySummaries: readonly CurrencyLedgerAuditSummary[];
	readonly unbalancedJournals: readonly UnbalancedJournalIssue[];
	readonly validationErrors: readonly LedgerValidationError[];
}

interface BalanceAccumulator {
	entryCount: number;
	debitsMinorUnits: number;
	creditsMinorUnits: number;
}

/**
 * Verifies double-entry ledger invariants strictly per currency in integer
 * minor units. Never converts, sums, or compares amounts across currencies.
 */
export const auditLedgerEntries = (
	entries: readonly LedgerEntryRecord[],
): LedgerAuditReport => {
	const totalsByCurrency = new Map<string, BalanceAccumulator>();
	const totalsByJournalAndCurrency = new Map<
		string,
		{
			readonly journalId: string;
			readonly currency: string;
			debitsMinorUnits: number;
			creditsMinorUnits: number;
		}
	>();
	const validationErrors: LedgerValidationError[] = [];

	for (let entryIndex = 0; entryIndex < entries.length; entryIndex += 1) {
		const entry = entries[entryIndex];
		if (entry === undefined) {
			continue;
		}

		const normalizedCurrency = entry.currency.trim().toUpperCase();
		if (normalizedCurrency.length !== 3) {
			validationErrors.push({
				entryIndex,
				entryId: entry.id,
				reason: `Invalid ISO-4217 currency code '${entry.currency}'.`,
			});
			continue;
		}

		if (!Number.isInteger(entry.amountMinorUnits) || entry.amountMinorUnits < 0) {
			validationErrors.push({
				entryIndex,
				entryId: entry.id,
				reason: `Amount must be a non-negative integer in minor units (received ${String(entry.amountMinorUnits)}).`,
			});
			continue;
		}

		if (entry.direction !== "debit" && entry.direction !== "credit") {
			validationErrors.push({
				entryIndex,
				entryId: entry.id,
				reason: `Invalid ledger direction '${String(entry.direction)}'. Expected 'debit' or 'credit'.`,
			});
			continue;
		}

		let currencyAccumulator = totalsByCurrency.get(normalizedCurrency);
		if (currencyAccumulator === undefined) {
			currencyAccumulator = {
				entryCount: 0,
				debitsMinorUnits: 0,
				creditsMinorUnits: 0,
			};
			totalsByCurrency.set(normalizedCurrency, currencyAccumulator);
		}

		currencyAccumulator.entryCount += 1;
		if (entry.direction === "debit") {
			currencyAccumulator.debitsMinorUnits += entry.amountMinorUnits;
		} else {
			currencyAccumulator.creditsMinorUnits += entry.amountMinorUnits;
		}

		const journalId = entry.journalEntryId ?? entry.transactionId;
		if (journalId !== undefined && journalId.trim().length > 0) {
			const compositeKey = `${journalId}::${normalizedCurrency}`;
			let journalAccumulator = totalsByJournalAndCurrency.get(compositeKey);
			if (journalAccumulator === undefined) {
				journalAccumulator = {
					journalId,
					currency: normalizedCurrency,
					debitsMinorUnits: 0,
					creditsMinorUnits: 0,
				};
				totalsByJournalAndCurrency.set(compositeKey, journalAccumulator);
			}
			if (entry.direction === "debit") {
				journalAccumulator.debitsMinorUnits += entry.amountMinorUnits;
			} else {
				journalAccumulator.creditsMinorUnits += entry.amountMinorUnits;
			}
		}
	}

	const currencySummaries: CurrencyLedgerAuditSummary[] = Array.from(
		totalsByCurrency.entries(),
	)
		.sort(([leftCurrency], [rightCurrency]) =>
			leftCurrency.localeCompare(rightCurrency),
		)
		.map(([currency, accumulator]) => {
			const netImbalanceMinorUnits =
				accumulator.debitsMinorUnits - accumulator.creditsMinorUnits;
			return {
				currency,
				entryCount: accumulator.entryCount,
				totalDebitsMinorUnits: accumulator.debitsMinorUnits,
				totalCreditsMinorUnits: accumulator.creditsMinorUnits,
				netImbalanceMinorUnits,
				isBalanced: netImbalanceMinorUnits === 0,
			};
		});

	const unbalancedJournals: UnbalancedJournalIssue[] = [];
	for (const journalAccumulator of totalsByJournalAndCurrency.values()) {
		const netImbalanceMinorUnits =
			journalAccumulator.debitsMinorUnits -
			journalAccumulator.creditsMinorUnits;
		if (netImbalanceMinorUnits !== 0) {
			unbalancedJournals.push({
				journalId: journalAccumulator.journalId,
				currency: journalAccumulator.currency,
				debitsMinorUnits: journalAccumulator.debitsMinorUnits,
				creditsMinorUnits: journalAccumulator.creditsMinorUnits,
				netImbalanceMinorUnits,
			});
		}
	}

	const isBalancedAcrossAllCurrencies =
		validationErrors.length === 0 &&
		unbalancedJournals.length === 0 &&
		currencySummaries.every((summary) => summary.isBalanced);

	return {
		totalEntriesAudited: entries.length,
		isBalancedAcrossAllCurrencies,
		currencySummaries,
		unbalancedJournals,
		validationErrors,
	};
};
