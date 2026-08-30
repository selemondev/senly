import type {
	ParsedPullTransaction,
	ParsedPullTransactions,
} from "@/core/providers/daraja/types";

/**
 * Inbound-C2B recovery sweep: page through the last 48h of pulled transactions
 * and feed each through the idempotent capture path, so a C2B confirmation that
 * Safaricom discarded (e.g. our endpoint 5xx'd) is still settled. Convergence
 * with a later live callback is guaranteed by the receipt/TransID dedup (see
 * `daraja-c2b.test.ts` "Pull Transactions recovery convergence").
 *
 * The pagination is offset-based (row offset, not page number): keep advancing
 * until a page returns empty (ResponseCode 1001) or fewer rows than a full page.
 * A per-transaction recovery error is counted and skipped — one bad row must
 * never abort the sweep.
 */
export type PulledRecoveryOutcome = "recovered" | "duplicate" | "unmatched";

export interface PulledTransactionsSummary {
	pages: number;
	transactions: number;
	recovered: number;
	duplicates: number;
	unmatched: number;
	errors: number;
}

export interface SweepPulledTransactionsDeps {
	/** Fetch one page of pulled transactions starting at `offset`. */
	pullPage: (offset: number) => Promise<ParsedPullTransactions>;
	/** Recover one pulled transaction through the idempotent capture path. */
	recover: (tx: ParsedPullTransaction) => Promise<PulledRecoveryOutcome>;
	/**
	 * Expected maximum rows per page. When known, a shorter page ends the sweep
	 * one fetch early; when omitted, the sweep relies solely on an empty page
	 * (ResponseCode 1001) to terminate — correct for any provider page size.
	 */
	pageSize?: number;
	/** Safety bound on pages walked in one sweep (default 20). */
	maxPages?: number;
	logger?: {
		warn: (message: string, fields?: Record<string, unknown>) => void;
	};
}

export const sweepPulledTransactions = async (
	deps: SweepPulledTransactionsDeps,
): Promise<PulledTransactionsSummary> => {
	const summary: PulledTransactionsSummary = {
		pages: 0,
		transactions: 0,
		recovered: 0,
		duplicates: 0,
		unmatched: 0,
		errors: 0,
	};
	const maxPages = deps.maxPages ?? 20;
	let offset = 0;

	for (let page = 0; page < maxPages; page++) {
		const result = await deps.pullPage(offset);
		summary.pages++;

		if (result.total_returned === 0) {
			// No rows returned. A genuinely exhausted window returns ResponseCode 1001;
			// zero rows with any other code means the provider returned an error page —
			// surface it instead of reporting a clean, complete run. (A page that DID
			// return rows but had them all dropped by parsing is not treated as empty:
			// total_returned stays > 0, so the sweep advances past it rather than
			// stopping short of later pages.)
			if (result.response_code !== "1001") {
				deps.logger?.warn(
					"Pull sweep: stopped on an empty page with a non-1001 response code (possible provider error)",
					{ responseCode: result.response_code, offset, ...summary },
				);
			}
			break;
		}

		for (const tx of result.transactions) {
			summary.transactions++;
			try {
				const outcome = await deps.recover(tx);
				if (outcome === "recovered") summary.recovered++;
				else if (outcome === "duplicate") summary.duplicates++;
				else summary.unmatched++;
			} catch (error) {
				summary.errors++;
				deps.logger?.warn(
					"Pull sweep: failed to recover a pulled transaction (skipped)",
					{
						transactionId: tx.transaction_id,
						error: error instanceof Error ? error.message : String(error),
					},
				);
			}
		}

		// A short page is the last page; stop before an extra empty round-trip. Key
		// off the RAW provider row count, not the surviving parsed rows — a full page
		// with even one dropped/malformed row would otherwise look short and silently
		// skip every remaining page. The offset advances by the raw count for the same
		// reason: advancing by survivors would re-fetch (and re-drop) the same rows.
		if (deps.pageSize != null && result.total_returned < deps.pageSize) {
			break;
		}
		offset += result.total_returned;
	}

	if (summary.pages >= maxPages) {
		deps.logger?.warn(
			"Pull sweep: hit the max-pages bound; some transactions may not have been swept this run",
			{ maxPages, ...summary },
		);
	}

	return summary;
};
