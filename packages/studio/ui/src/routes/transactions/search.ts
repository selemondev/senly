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
import {
	facetSearchField,
	orderSearchField,
} from "../../components/data-table/search-fields";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

export const transactionsSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	type: facetSearchField(transactionTypeSchema),
	status: facetSearchField(transactionStatusSchema),
	order: orderSearchField,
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
	if (search.order !== undefined) query.order = search.order;
	return query;
};

export type LedgerGroup = {
	entryGroupId: string;
	currency: string;
	legs: LedgerEntry[];
	balanced: boolean;
};

export const groupLedgerEntries = (entries: LedgerEntry[]): LedgerGroup[] => {
	const groups: LedgerGroup[] = [];
	const byId = new Map<string, LedgerGroup>();
	for (const entry of entries) {
		const key = `${entry.entryGroupId}:${entry.currency}`;
		let group = byId.get(key);
		if (group === undefined) {
			group = {
				entryGroupId: entry.entryGroupId,
				currency: entry.currency,
				legs: [],
				balanced: true,
			};
			byId.set(key, group);
			groups.push(group);
		}
		group.legs.push(entry);
	}
	for (const group of groups) {
		const net = group.legs.reduce(
			(sum, leg) =>
				sum + BigInt(leg.direction === "DEBIT" ? leg.amount : -leg.amount),
			0n,
		);
		group.balanced = net === 0n;
	}
	return groups;
};
