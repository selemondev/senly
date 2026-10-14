import * as z from "zod";

import {
	DOMAIN_LIST_LIMIT_DEFAULT,
	receiptMatchSchema,
} from "../../../../src/lanes/domain/contract";
import type {
	ReceiptListQueryInput,
	ReceiptMatch,
} from "../../../../src/lanes/domain/contract";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";
import type { StatusTone } from "../../lib/domain-format";

/** Every field heals with `.catch`, so a hand-edited URL falls back to the newest page. */
export const receiptsSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	match: receiptMatchSchema.optional().catch(undefined),
	/** Held to the lane's 100-character cap, so an over-long hand-edited term heals to no search. */
	q: z.string().trim().min(1).max(100).optional().catch(undefined),
});

export type ReceiptsSearch = z.infer<typeof receiptsSearchSchema>;

export const initialReceiptsSearch: ReceiptsSearch = {
	limit: DOMAIN_LIST_LIMIT_DEFAULT,
};

export const receiptQueryFromSearch = (
	search: ReceiptsSearch,
): ReceiptListQueryInput => {
	const term = (search.q ?? "").trim();
	const query: ReceiptListQueryInput = {
		limit: search.limit,
		startingAfter: search.starting_after,
		endingBefore: search.ending_before,
	};
	if (search.match !== undefined) query.match = search.match;
	// The lane rejects an empty term, so a cleared box sends no search.
	if (term !== "") query.search = term;
	return query;
};

export const RECEIPT_MATCH_LABELS: Record<ReceiptMatch, string> = {
	matched: "Matched",
	claimed: "Claimed",
	unmatched: "Unmatched",
};

/** Unmatched money waits for someone to reconcile it, so it reads as a warning. */
export const RECEIPT_MATCH_TONES: Record<ReceiptMatch, StatusTone> = {
	matched: "positive",
	claimed: "info",
	unmatched: "warning",
};
