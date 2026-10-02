import type {
	ParsedPullTransaction,
	ParsedPullTransactions,
} from "@/core/providers/daraja/types";

// A discarded C2B confirmation still settles here; TransID dedup converges it with any later live callback.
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
	pullPage: (offset: number) => Promise<ParsedPullTransactions>;
	recover: (tx: ParsedPullTransaction) => Promise<PulledRecoveryOutcome>;
	/** Lets a short page end the sweep early; without it only an empty page (ResponseCode 1001) ends it. */
	pageSize?: number;
	/** Safety bound on pages per sweep; defaults to 20. */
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
			// Zero rows with any code but 1001 is an error page, not an exhausted window:
			// surface it instead of reporting a clean run.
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

		// Use the raw row count: a full page with one dropped row would otherwise look short and end the sweep.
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
