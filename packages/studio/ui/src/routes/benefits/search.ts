import * as z from "zod";

import {
	benefitIdSchema,
	benefitStateSchema,
	benefitTypeSchema,
	DOMAIN_LIST_LIMIT_DEFAULT,
} from "../../../../src/lanes/domain/contract";
import type { BenefitListQueryInput } from "../../../../src/lanes/domain/contract";
import {
	facetSearchField,
	orderSearchField,
} from "../../components/data-table/search-fields";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

export const benefitsSearchSchema = z
	.object({
		limit: pageSizeField,
		...cursorSearchFields,
		starting_after: benefitIdSchema.optional().catch(undefined),
		ending_before: benefitIdSchema.optional().catch(undefined),
		type: facetSearchField(benefitTypeSchema),
		state: facetSearchField(benefitStateSchema),
		order: orderSearchField,
		q: z.string().trim().min(1).max(100).optional().catch(undefined),
	})
	.transform((search) =>
		search.starting_after === undefined
			? search
			: { ...search, ending_before: undefined },
	);

export type BenefitsSearch = z.infer<typeof benefitsSearchSchema>;

export const initialBenefitsSearch: BenefitsSearch = {
	limit: DOMAIN_LIST_LIMIT_DEFAULT,
};

export const benefitQueryFromSearch = (
	search: BenefitsSearch,
): BenefitListQueryInput => {
	const query: BenefitListQueryInput = { limit: search.limit };
	if (search.starting_after !== undefined) {
		query.startingAfter = search.starting_after;
	}
	if (search.ending_before !== undefined) {
		query.endingBefore = search.ending_before;
	}
	if (search.type !== undefined) query.type = search.type;
	if (search.state !== undefined) query.state = search.state;
	if (search.order !== undefined) query.order = search.order;
	const term = (search.q ?? "").trim();
	if (term !== "") query.search = term;
	return query;
};
