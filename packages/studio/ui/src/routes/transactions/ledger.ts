import type { LedgerEntry } from "../../../../src/lanes/domain/contract";

export type LedgerTotal = {
	currency: string;
	debit: number;
	credit: number;
	balanced: boolean;
};

export const ledgerTotals = (
	entries: ReadonlyArray<
		Pick<LedgerEntry, "direction" | "amount" | "currency">
	>,
): LedgerTotal[] => {
	const byCurrency = new Map<string, LedgerTotal>();
	for (const entry of entries) {
		let total = byCurrency.get(entry.currency);
		if (total === undefined) {
			total = {
				currency: entry.currency,
				debit: 0,
				credit: 0,
				balanced: true,
			};
			byCurrency.set(entry.currency, total);
		}
		if (entry.direction === "DEBIT") total.debit += entry.amount;
		else total.credit += entry.amount;
	}
	return [...byCurrency.values()].map((total) => ({
		...total,
		balanced: total.debit === total.credit,
	}));
};

const REFUND_PREFIX = "ref_";

export const refundSourceId = (
	entries: ReadonlyArray<Pick<LedgerEntry, "sourceType" | "sourceId">>,
): string | null => {
	const source = entries.find(
		(entry) => entry.sourceType.toLowerCase() === "refund",
	)?.sourceId;
	if (source === undefined) return null;
	return source.startsWith(REFUND_PREFIX)
		? source
		: `${REFUND_PREFIX}${source}`;
};
