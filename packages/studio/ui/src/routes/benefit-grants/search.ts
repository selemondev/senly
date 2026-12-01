import * as z from "zod";

import {
	benefitFulfillmentStatusSchema,
	benefitGrantIdSchema,
	benefitGrantStatusSchema,
	benefitIdSchema,
	customerIdSchema,
	DOMAIN_LIST_LIMIT_DEFAULT,
} from "../../../../src/lanes/domain/contract";
import type { BenefitGrantListQueryInput } from "../../../../src/lanes/domain/contract";
import {
	facetSearchField,
	orderSearchField,
} from "../../components/data-table/search-fields";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

export const benefitGrantsSearchSchema = z
	.object({
		limit: pageSizeField,
		...cursorSearchFields,
		starting_after: benefitGrantIdSchema.optional().catch(undefined),
		ending_before: benefitGrantIdSchema.optional().catch(undefined),
		status: facetSearchField(benefitGrantStatusSchema),
		fulfillment: facetSearchField(benefitFulfillmentStatusSchema),
		order: orderSearchField,
		benefit: benefitIdSchema.optional().catch(undefined),
		customer: customerIdSchema.optional().catch(undefined),
	})
	.transform((search) =>
		search.starting_after === undefined
			? search
			: { ...search, ending_before: undefined },
	);

export type BenefitGrantsSearch = z.infer<typeof benefitGrantsSearchSchema>;

export const initialBenefitGrantsSearch: BenefitGrantsSearch = {
	limit: DOMAIN_LIST_LIMIT_DEFAULT,
};

export const benefitGrantQueryFromSearch = (
	search: BenefitGrantsSearch,
): BenefitGrantListQueryInput => {
	const query: BenefitGrantListQueryInput = { limit: search.limit };
	if (search.starting_after !== undefined) {
		query.startingAfter = search.starting_after;
	}
	if (search.ending_before !== undefined) {
		query.endingBefore = search.ending_before;
	}
	if (search.status !== undefined) query.status = search.status;
	if (search.fulfillment !== undefined) query.fulfillment = search.fulfillment;
	if (search.benefit !== undefined) query.benefit = search.benefit;
	if (search.customer !== undefined) query.customer = search.customer;
	if (search.order !== undefined) query.order = search.order;
	return query;
};
