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
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";
import type { StatusTone } from "../../lib/domain-format";

export const receiptsSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	match: receiptMatchSchema.optional().catch(undefined),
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
	if (term !== "") query.search = term;
	return query;
};

export const RECEIPT_MATCH_LABELS: Record<ReceiptMatch, string> = {
	matched: "Matched",
	credited: "Credited",
	claimed: "Claimed",
	unmatched: "Unmatched",
	unverified: "Unverified",
};

export const RECEIPT_MATCH_TONES: Record<ReceiptMatch, StatusTone> = {
	matched: "positive",
	credited: "positive",
	claimed: "info",
	unmatched: "warning",
	unverified: "neutral",
};

export const RECEIPT_MATCH_REASON_LABELS: Record<ReceiptMatchReason, string> = {
	unverified: "Not verified with provider",
	unknown_account: "Unknown account number",
	invoice_not_applied: "Invoice exists, not applied",
};
