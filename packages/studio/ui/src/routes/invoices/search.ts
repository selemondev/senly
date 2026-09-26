import * as z from "zod";

import {
	customerIdSchema,
	DOMAIN_LIST_LIMIT_DEFAULT,
	invoiceStatusSchema,
} from "../../../../src/lanes/domain/contract";
import type { InvoiceListQuery } from "../../../../src/lanes/domain/contract";
import { cursorSearchFields } from "../../lib/cursor-pager";

/**
 * The invoices list keeps its whole state in the URL, so a shared link or a
 * reload reproduces the exact page. Every field self-heals with `.catch(...)`,
 * so a hand-edited URL degrades to the first unfiltered page; the paging model
 * is `lib/cursor-pager.ts`'s.
 */
export const PAGE_SIZES = [25, 50, 100] as const;

const isPageSize = (value: number): boolean =>
	PAGE_SIZES.some((size) => size === value);

/** `invoiceListQuerySchema`'s own cap on `number`, measured after trimming. */
const NUMBER_TERM_MAX = 20;

export const invoicesSearchSchema = z.object({
	// Held to the picker's sizes, not the lane's range: a limit the select
	// has no item for would leave it showing nothing.
	limit: z.coerce
		.number()
		.int()
		.refine(isPageSize)
		.catch(DOMAIN_LIST_LIMIT_DEFAULT),
	...cursorSearchFields,
	status: invoiceStatusSchema.optional().catch(undefined),
	/**
	 * One customer's invoices. Held to the lane's id shape, so a hand-edited
	 * customer heals to no filter instead of an invalid_query.
	 */
	customer: customerIdSchema.optional().catch(undefined),
	/**
	 * Exact invoice number, as typed; trimmed only on its way to the lane.
	 * Held to the lane's cap on the trimmed term, so an over-long hand-edited
	 * number heals to no search instead of an invalid_query.
	 */
	number: z
		.string()
		.refine((term) => term.trim().length <= NUMBER_TERM_MAX)
		.default("")
		.catch(""),
});

export type InvoicesSearch = z.infer<typeof invoicesSearchSchema>;

/** The search an invoices link starts from: first page, no filter. */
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
	// An empty box is no search: the lane's schema rejects `""`.
	if (term !== "") query.number = term;
	return query;
};
