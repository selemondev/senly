import * as z from "zod";

import { DOMAIN_LIST_LIMIT_DEFAULT } from "../../../../src/lanes/domain/contract";
import type {
	LedgerFindingListQueryInput,
	LedgerFindingSeverity,
} from "../../../../src/lanes/domain/contract";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";
import type { StatusTone } from "../../lib/domain-format";

export const ledgerFindingsSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
});

export type LedgerFindingsSearch = z.infer<typeof ledgerFindingsSearchSchema>;

export const initialLedgerFindingsSearch: LedgerFindingsSearch = {
	limit: DOMAIN_LIST_LIMIT_DEFAULT,
};

export const ledgerFindingQueryFromSearch = (
	search: LedgerFindingsSearch,
): LedgerFindingListQueryInput => ({
	limit: search.limit,
	startingAfter: search.starting_after,
	endingBefore: search.ending_before,
});

export const LEDGER_FINDING_SEVERITY_LABELS: Record<
	LedgerFindingSeverity,
	string
> = {
	CRITICAL: "Critical",
	HIGH: "High",
};

export const LEDGER_FINDING_SEVERITY_TONES: Record<
	LedgerFindingSeverity,
	StatusTone
> = {
	CRITICAL: "negative",
	HIGH: "warning",
};
