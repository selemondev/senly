import * as z from "zod";

import {
	customerIdSchema,
	DOMAIN_LIST_LIMIT_DEFAULT,
	invoiceListQuerySchema,
	invoiceStatusSchema,
} from "../../../../src/lanes/domain/contract";
import type { InvoiceListQuery } from "../../../../src/lanes/domain/contract";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

/** Read off the lane's schema so the box and the URL cannot drift from its cap. */
export const NUMBER_TERM_MAX =
	invoiceListQuerySchema.shape.number.unwrap().maxLength ?? Infinity;

/** Every field heals with `.catch`, so a hand-edited URL falls back to the first unfiltered page. */
export const invoicesSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	status: invoiceStatusSchema.optional().catch(undefined),
	/** Held to the lane's id shape, so a hand-edited customer heals to no filter. */
	customer: customerIdSchema.optional().catch(undefined),
	/** Held to the lane's cap on the trimmed term, so an over-long hand-edited number heals to no search. */
	number: z
		.string()
		.refine((term) => term.trim().length <= NUMBER_TERM_MAX)
		.default("")
		.catch(""),
});

export type InvoicesSearch = z.infer<typeof invoicesSearchSchema>;

export const initialInvoicesSearch: InvoicesSearch = {
	limit: DOMAIN_LIST_LIMIT_DEFAULT,
	number: "",
};

export const invoiceQueryFromSearch = (
	search: InvoicesSearch,
): InvoiceListQuery => {
	const query: InvoiceListQuery = {
		limit: search.limit,
		startingAfter: search.starting_after,
		endingBefore: search.ending_before,
	};
	if (search.status !== undefined) query.status = search.status;
	if (search.customer !== undefined) query.customer = search.customer;
	const term = search.number.trim();
	// The lane rejects an empty term, so a cleared box sends no search.
	if (term !== "") query.number = term;
	return query;
};
