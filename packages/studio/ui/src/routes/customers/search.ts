import * as z from "zod";

import { CUSTOMERS_LIMIT_DEFAULT } from "../../../../src/lanes/domain/contract";
import type { CustomerListQueryInput } from "../../../../src/lanes/domain/contract";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

export const customersSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	q: z.string().optional().catch(undefined),
	balance: z.literal("held").optional().catch(undefined),
});

export type CustomersSearch = z.infer<typeof customersSearchSchema>;

export const initialCustomersSearch: CustomersSearch = {
	limit: CUSTOMERS_LIMIT_DEFAULT,
};

export const customerQueryFromSearch = (
	search: CustomersSearch,
): CustomerListQueryInput => {
	const term = (search.q ?? "").trim();
	const query: CustomerListQueryInput = {
		limit: search.limit,
		startingAfter: search.starting_after,
		endingBefore: search.ending_before,
	};
	if (term !== "") query.search = term;
	if (search.balance === "held") query.hasBalance = true;
	return query;
};
