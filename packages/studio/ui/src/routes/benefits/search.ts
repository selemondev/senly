import * as z from "zod";

import {
	benefitIdSchema,
	benefitStateSchema,
	benefitTypeSchema,
	DOMAIN_LIST_LIMIT_DEFAULT,
} from "../../../../src/lanes/domain/contract";
import type { BenefitListQueryInput } from "../../../../src/lanes/domain/contract";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

/** Every field heals with `.catch`, so a hand-edited URL falls back to the first page of live benefits. */
export const benefitsSearchSchema = z
	.object({
		limit: pageSizeField,
		...cursorSearchFields,
		// The lane rejects a cursor that is not a benefit id, so a bad one falls back to the first page.
		starting_after: benefitIdSchema.optional().catch(undefined),
		ending_before: benefitIdSchema.optional().catch(undefined),
		type: benefitTypeSchema.optional().catch(undefined),
		state: benefitStateSchema.optional().catch(undefined),
		/** Held to the lane's 100-character cap, so an over-long hand-edited term heals to no search. */
		q: z.string().trim().min(1).max(100).optional().catch(undefined),
	})
	// The lane rejects both cursors together, so a URL carrying both keeps only `starting_after`.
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
	// The lane rejects an empty term, so a cleared box sends no search.
	const term = (search.q ?? "").trim();
	if (term !== "") query.search = term;
	return query;
};
