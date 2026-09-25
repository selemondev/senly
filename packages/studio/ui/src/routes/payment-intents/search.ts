import * as z from "zod";

import {
	DOMAIN_LIST_LIMIT_DEFAULT,
	DOMAIN_LIST_LIMIT_MAX,
	paymentIntentStatusSchema,
} from "../../../../src/lanes/domain/contract";
import type { PaymentIntentListQueryInput } from "../../../../src/lanes/domain/contract";
import { cursorSearchFields } from "../../lib/cursor-pager";

/**
 * The payment-intents list keeps its whole state in the URL, so a shared link
 * or a reload reproduces the exact page. Every field self-heals with
 * `.catch(...)`, so a hand-edited URL degrades to the newest page; the paging
 * model is `lib/cursor-pager.ts`'s.
 */
export const PAGE_SIZES = [25, 50, 100] as const;

export const paymentIntentsSearchSchema = z.object({
	limit: z.coerce
		.number()
		.int()
		.min(1)
		.max(DOMAIN_LIST_LIMIT_MAX)
		.catch(DOMAIN_LIST_LIMIT_DEFAULT),
	...cursorSearchFields,
	/** Lifecycle filter; an unknown value self-heals to no filter. */
	status: paymentIntentStatusSchema.optional().catch(undefined),
	/** Narrows to one customer's intents; the id the list was linked from. */
	customer: z.string().min(1).optional().catch(undefined),
});

export type PaymentIntentsSearch = z.infer<typeof paymentIntentsSearchSchema>;

/** The search a payment-intents link starts from: newest page, no filter. */
export const initialPaymentIntentsSearch: PaymentIntentsSearch = {
	limit: DOMAIN_LIST_LIMIT_DEFAULT,
};

export const paymentIntentQueryFromSearch = (
	search: PaymentIntentsSearch,
): PaymentIntentListQueryInput => {
	const query: PaymentIntentListQueryInput = {
		limit: search.limit,
		startingAfter: search.starting_after,
		endingBefore: search.ending_before,
	};
	if (search.status !== undefined) query.status = search.status;
	if (search.customer !== undefined) query.customer = search.customer;
	return query;
};
