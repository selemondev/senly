import * as z from "zod";

import {
	creditNoteOutcomeSchema,
	creditNoteStatusSchema,
	customerIdSchema,
	DOMAIN_LIST_LIMIT_DEFAULT,
	invoiceIdSchema,
} from "../../../../src/lanes/domain/contract";
import type { CreditNoteListQueryInput } from "../../../../src/lanes/domain/contract";
import {
	facetSearchField,
	orderSearchField,
} from "../../components/data-table/search-fields";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

export const creditNotesSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	status: facetSearchField(creditNoteStatusSchema),
	outcome: facetSearchField(creditNoteOutcomeSchema),
	order: orderSearchField,
	invoice: invoiceIdSchema.optional().catch(undefined),
	customer: customerIdSchema.optional().catch(undefined),
});

export type CreditNotesSearch = z.infer<typeof creditNotesSearchSchema>;

export const initialCreditNotesSearch: CreditNotesSearch = {
	limit: DOMAIN_LIST_LIMIT_DEFAULT,
};

export const creditNoteQueryFromSearch = (
	search: CreditNotesSearch,
): CreditNoteListQueryInput => {
	const query: CreditNoteListQueryInput = {
		limit: search.limit,
		startingAfter: search.starting_after,
		endingBefore: search.ending_before,
	};
	if (search.status !== undefined) query.status = search.status;
	if (search.outcome !== undefined) query.outcome = search.outcome;
	if (search.invoice !== undefined) query.invoice = search.invoice;
	if (search.customer !== undefined) query.customer = search.customer;
	if (search.order !== undefined) query.order = search.order;
	return query;
};
