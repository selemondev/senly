import * as z from "zod";

import {
	DOMAIN_LIST_LIMIT_DEFAULT,
	DOMAIN_LIST_LIMIT_MAX,
	transactionStatusSchema,
	transactionTypeSchema,
} from "../../../../src/lanes/domain/contract";
import type {
	LedgerEntry,
	TransactionListQueryInput,
} from "../../../../src/lanes/domain/contract";
import { cursorSearchFields } from "../../lib/cursor-pager";

/**
 * The transactions list keeps its whole state in the URL — page size, the
 * cursor on screen, which page that is, and the three filters (type, status,
 * and a customer this list was narrowed to). A shared link reproduces the
 * exact page; a reload does not throw the reader to page one.
 *
 * Every field self-heals with `.catch(...)`: a hand-edited URL degrades to
 * the newest page rather than an error boundary. The paging model is every
 * list's: see `lib/cursor-pager.ts`.
 */
export const PAGE_SIZES = [25, 50, 100] as const;

export const transactionsSearchSchema = z.object({
	limit: z.coerce
		.number()
		.int()
		.min(1)
		.max(DOMAIN_LIST_LIMIT_MAX)
		.catch(DOMAIN_LIST_LIMIT_DEFAULT),
	...cursorSearchFields,
	/** Direction filter; an unknown value self-heals to no filter. */
	type: transactionTypeSchema.optional().catch(undefined),
	/** Lifecycle filter; an unknown value self-heals to no filter. */
	status: transactionStatusSchema.optional().catch(undefined),
	/** Narrows to one customer's transactions; the id linked from. */
	customer: z.string().min(1).optional().catch(undefined),
});

export type TransactionsSearch = z.infer<typeof transactionsSearchSchema>;

/** The search a transactions link starts from: newest page, no filter. */
export const initialTransactionsSearch: TransactionsSearch = {
	limit: DOMAIN_LIST_LIMIT_DEFAULT,
};

/** Turn the validated search into the wire query the lane's list route reads. */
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

/** A transaction's double entry, folded into the groups the detail renders. */
export type LedgerGroup = {
	entryGroupId: string;
	legs: LedgerEntry[];
	/**
	 * Whether the group's debits and credits cancel. Display only: the
	 * balance is the writer's invariant, surfaced here so a reader can see it
	 * held, never re-derived as a correctness gate.
	 */
	balanced: boolean;
};

/**
 * Fold a transaction's ledger legs into their entry groups, first-seen order
 * kept so the detail lists them as the writer wrote them. `balanced` sums a
 * DEBIT as positive and a CREDIT as negative — a settled group nets to zero.
 */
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
