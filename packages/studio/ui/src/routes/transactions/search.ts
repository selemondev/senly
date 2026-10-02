import * as z from "zod";

import {
	DOMAIN_LIST_LIMIT_DEFAULT,
	transactionStatusSchema,
	transactionTypeSchema,
} from "../../../../src/lanes/domain/contract";
import type {
	LedgerEntry,
	TransactionListQueryInput,
} from "../../../../src/lanes/domain/contract";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

/** Every field heals with `.catch`, so a hand-edited URL falls back to the newest page. */
export const transactionsSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	type: transactionTypeSchema.optional().catch(undefined),
	status: transactionStatusSchema.optional().catch(undefined),
	customer: z.string().min(1).optional().catch(undefined),
});

export type TransactionsSearch = z.infer<typeof transactionsSearchSchema>;

export const initialTransactionsSearch: TransactionsSearch = {
	limit: DOMAIN_LIST_LIMIT_DEFAULT,
};

export const transactionQueryFromSearch = (
	search: TransactionsSearch,
): TransactionListQueryInput => {
	const query: TransactionListQueryInput = {
		limit: search.limit,
		startingAfter: search.starting_after,
		endingBefore: search.ending_before,
	};
	if (search.type !== undefined) query.type = search.type;
	if (search.status !== undefined) query.status = search.status;
	if (search.customer !== undefined) query.customer = search.customer;
	return query;
};

export type LedgerGroup = {
	entryGroupId: string;
	legs: LedgerEntry[];
	/** Display only: balance is the writer's invariant, shown here, never used as a correctness gate. */
	balanced: boolean;
};

/** Keeps first-seen order so the detail lists groups as the writer wrote them. */
export const groupLedgerEntries = (entries: LedgerEntry[]): LedgerGroup[] => {
	const groups: LedgerGroup[] = [];
	const byId = new Map<string, LedgerGroup>();
	for (const entry of entries) {
		let group = byId.get(entry.entryGroupId);
		if (group === undefined) {
			group = { entryGroupId: entry.entryGroupId, legs: [], balanced: true };
			byId.set(entry.entryGroupId, group);
			groups.push(group);
		}
		group.legs.push(entry);
	}
	for (const group of groups) {
		const net = group.legs.reduce(
			(sum, leg) =>
				sum + (leg.direction === "DEBIT" ? leg.amount : -leg.amount),
			0,
		);
		group.balanced = net === 0;
	}
	return groups;
};
