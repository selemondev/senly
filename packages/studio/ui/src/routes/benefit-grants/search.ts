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
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

/** Every field heals with `.catch`, so a hand-edited URL falls back to the first unfiltered page. */
export const benefitGrantsSearchSchema = z
	.object({
		limit: pageSizeField,
		...cursorSearchFields,
		// The lane rejects a cursor that is not a grant id, so a bad one falls back to the first page.
		starting_after: benefitGrantIdSchema.optional().catch(undefined),
		ending_before: benefitGrantIdSchema.optional().catch(undefined),
		status: benefitGrantStatusSchema.optional().catch(undefined),
		fulfillment: benefitFulfillmentStatusSchema.optional().catch(undefined),
		benefit: benefitIdSchema.optional().catch(undefined),
		customer: customerIdSchema.optional().catch(undefined),
	})
	// The lane rejects both cursors together, so a URL carrying both keeps only `starting_after`.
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
	return query;
};
