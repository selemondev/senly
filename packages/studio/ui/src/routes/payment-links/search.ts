import * as z from "zod";

import {
	DOMAIN_LIST_LIMIT_DEFAULT,
	paymentLinkIdSchema,
} from "../../../../src/lanes/domain/contract";
import type { PaymentLinkListQuery } from "../../../../src/lanes/domain/contract";
import { orderSearchField } from "../../components/data-table/search-fields";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";
import { toActive } from "../webhooks/search";

export const paymentLinksSearchSchema = z
	.object({
		limit: pageSizeField,
		...cursorSearchFields,
		starting_after: paymentLinkIdSchema.optional().catch(undefined),
		ending_before: paymentLinkIdSchema.optional().catch(undefined),
		active: z.preprocess(toActive, z.boolean().optional()).catch(undefined),
		order: orderSearchField,
	})
	.transform((search) =>
		search.starting_after === undefined
			? search
			: { ...search, ending_before: undefined },
	);

export type PaymentLinksSearch = z.infer<typeof paymentLinksSearchSchema>;

export const initialPaymentLinksSearch: PaymentLinksSearch = {
	limit: DOMAIN_LIST_LIMIT_DEFAULT,
};

export const paymentLinkQueryFromSearch = (
	search: PaymentLinksSearch,
): PaymentLinkListQuery => {
	const query: PaymentLinkListQuery = { limit: search.limit };
	if (search.starting_after !== undefined) {
		query.startingAfter = search.starting_after;
	}
	if (search.ending_before !== undefined) {
		query.endingBefore = search.ending_before;
	}
	if (search.active !== undefined) query.active = search.active;
	if (search.order !== undefined) query.order = search.order;
	return query;
};
