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

/**
 * An entry as read from a source the auditor does not trust: the direction
 * and amount are checked, not assumed.
 */
export interface LedgerEntryInput {
	readonly id?: string;
	readonly journalEntryId?: string;
	readonly transactionId?: string;
	readonly accountId?: string;
	readonly direction: string;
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
	/** False when no valid entry was audited: an empty audit proves nothing. */
	readonly isBalancedAcrossAllCurrencies: boolean;
	readonly balanceChecksApplied: boolean;
	readonly currencySummaries: readonly CurrencyLedgerAuditSummary[];
	readonly unbalancedJournals: readonly UnbalancedJournalIssue[];
	readonly validationErrors: readonly LedgerValidationError[];
}

export interface LedgerAuditOptions {
	/**
	 * When false, entries are only validated. Use it when the entries are a
	 * filtered slice, such as one account, where groups cannot balance.
	 */
	readonly checkBalances?: boolean;
}

interface BalanceAccumulator {
	entryCount: number;
	debitsMinorUnits: number;
	creditsMinorUnits: number;
}

const CURRENCY_PATTERN = /^[A-Z]{3}$/;

/**
 * Verifies double-entry ledger invariants strictly per currency in integer
 * minor units. Never converts, sums, or compares amounts across currencies.
 */
export const auditLedgerEntries = (
	entries: readonly LedgerEntryInput[],
	options: LedgerAuditOptions = {},
): LedgerAuditReport => {
	const checkBalances = options.checkBalances ?? true;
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
	let validEntryCount = 0;

	for (let entryIndex = 0; entryIndex < entries.length; entryIndex += 1) {
		const entry = entries[entryIndex];
		if (entry === undefined) {
			continue;
		}

		const normalizedCurrency = entry.currency.trim().toUpperCase();
		if (!CURRENCY_PATTERN.test(normalizedCurrency)) {
			validationErrors.push({
				entryIndex,
				entryId: entry.id,
				reason: `Invalid ISO-4217 currency code '${entry.currency}'.`,
			});
			continue;
		}

		if (
			!Number.isSafeInteger(entry.amountMinorUnits) ||
			entry.amountMinorUnits < 0
		) {
			validationErrors.push({
				entryIndex,
				entryId: entry.id,
				reason: `Amount must be a non-negative integer in minor units (received ${String(entry.amountMinorUnits)}).`,
			});
			continue;
		}

		const direction = entry.direction.trim().toLowerCase();
		if (direction !== "debit" && direction !== "credit") {
			validationErrors.push({
				entryIndex,
				entryId: entry.id,
				reason: `Invalid ledger direction '${entry.direction}'. Expected 'debit' or 'credit'.`,
			});
			continue;
		}

		validEntryCount += 1;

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
		if (direction === "debit") {
			currencyAccumulator.debitsMinorUnits += entry.amountMinorUnits;
		} else {
			currencyAccumulator.creditsMinorUnits += entry.amountMinorUnits;
		}

		const journalId = entry.journalEntryId ?? entry.transactionId;
		if (
			checkBalances &&
			journalId !== undefined &&
			journalId.trim().length > 0
		) {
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
			if (direction === "debit") {
				journalAccumulator.debitsMinorUnits += entry.amountMinorUnits;
			} else {
				journalAccumulator.creditsMinorUnits += entry.amountMinorUnits;
			}
		}
	}

	const currencySummaries: CurrencyLedgerAuditSummary[] = [
		...totalsByCurrency.entries(),
	]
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
				isBalanced: !checkBalances || netImbalanceMinorUnits === 0,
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
		checkBalances &&
		validEntryCount > 0 &&
		validationErrors.length === 0 &&
		unbalancedJournals.length === 0 &&
		currencySummaries.every((summary) => summary.isBalanced);

	return {
		totalEntriesAudited: entries.length,
		isBalancedAcrossAllCurrencies,
		balanceChecksApplied: checkBalances,
		currencySummaries,
		unbalancedJournals,
		validationErrors,
	};
};
