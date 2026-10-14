import * as z from "zod";

import {
	customerIdSchema,
	DOMAIN_LIST_LIMIT_DEFAULT,
	invoiceListQuerySchema,
	invoiceStatusSchema,
} from "../../../../src/lanes/domain/contract";
import type { InvoiceListQuery } from "../../../../src/lanes/domain/contract";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

export const NUMBER_TERM_MAX =
	invoiceListQuerySchema.shape.number.unwrap().maxLength ?? Infinity;

export const invoicesSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	status: invoiceStatusSchema.optional().catch(undefined),
	customer: customerIdSchema.optional().catch(undefined),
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
	if (term !== "") query.number = term;
	return query;
};
