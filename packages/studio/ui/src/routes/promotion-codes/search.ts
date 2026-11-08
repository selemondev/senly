import * as z from "zod";

import { DOMAIN_LIST_LIMIT_DEFAULT } from "../../../../src/lanes/domain/contract";
import type { DiscountListQuery } from "../../../../src/lanes/domain/contract";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

const CODE_TERM_MAX = 50;

export const promotionCodesSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	code: z
		.string()
		.refine((term) => term.trim().length <= CODE_TERM_MAX)
		.default("")
		.catch(""),
});

export type PromotionCodesSearch = z.infer<typeof promotionCodesSearchSchema>;

export const initialPromotionCodesSearch: PromotionCodesSearch = {
	limit: DOMAIN_LIST_LIMIT_DEFAULT,
	code: "",
};

export const promotionCodeQueryFromSearch = (
	search: PromotionCodesSearch,
): DiscountListQuery => {
	const query: DiscountListQuery = {
		limit: search.limit,
		startingAfter: search.starting_after,
		endingBefore: search.ending_before,
	};
	const term = search.code.trim();
	if (term !== "") query.code = term;
	return query;
};
