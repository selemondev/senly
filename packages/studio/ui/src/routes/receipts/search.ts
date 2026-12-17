import * as z from "zod";

import {
	DOMAIN_LIST_LIMIT_DEFAULT,
	receiptMatchSchema,
} from "../../../../src/lanes/domain/contract";
import type {
	ReceiptListQueryInput,
	ReceiptMatch,
	ReceiptMatchReason,
} from "../../../../src/lanes/domain/contract";
import {
	facetSearchField,
	orderSearchField,
} from "../../components/data-table/search-fields";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";
import type { StatusTone } from "../../lib/domain-format";

export const receiptsSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	match: facetSearchField(receiptMatchSchema),
	order: orderSearchField,
	review_reason: z.string().trim().min(1).max(64).optional().catch(undefined),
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
	if (search.review_reason !== undefined) {
		query.reviewReason = search.review_reason;
	}
	if (term !== "") query.search = term;
	if (search.order !== undefined) query.order = search.order;
	return query;
};

export const RECEIPT_MATCH_LABELS: Record<ReceiptMatch, string> = {
	matched: "Matched",
	credited: "Credited",
	claimed: "Claimed",
	unmatched: "Unmatched",
	unverified: "Unverified",
	held: "Held",
	needs_review: "Needs review",
	ignored: "Ignored",
};

export const RECEIPT_MATCH_TONES: Record<ReceiptMatch, StatusTone> = {
	matched: "positive",
	credited: "positive",
	claimed: "info",
	unmatched: "warning",
	unverified: "neutral",
	held: "info",
	needs_review: "warning",
	ignored: "neutral",
};

export const RECEIPT_MATCH_REASON_LABELS: Record<ReceiptMatchReason, string> = {
	unverified: "Not verified with provider",
	unknown_account: "Unknown account number",
	invoice_not_applied: "Invoice exists, not applied",
};
