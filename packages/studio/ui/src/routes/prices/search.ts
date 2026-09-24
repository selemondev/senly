import * as z from "zod";

import {
	DOMAIN_LIST_LIMIT_DEFAULT,
	priceStatusSchema,
	priceTypeSchema,
	pricingModelSchema,
	productIdSchema,
} from "../../../../src/lanes/domain/contract";
import type { PriceListQuery } from "../../../../src/lanes/domain/contract";
import { cursorSearchFields } from "../../lib/cursor-pager";

/**
 * The prices list keeps its whole state in the URL, so a shared link or a
 * reload reproduces the exact page. Every field self-heals with `.catch(...)`,
 * so a hand-edited URL degrades to the first unfiltered page; the paging model
 * is `lib/cursor-pager.ts`'s.
 */
export const PAGE_SIZES = [25, 50, 100] as const;

const isPageSize = (value: number): boolean =>
	PAGE_SIZES.some((size) => size === value);

export const pricesSearchSchema = z.object({
	// Held to the picker's sizes, not the lane's range: a limit the select
	// has no item for would leave it showing nothing.
	limit: z.coerce
		.number()
		.int()
		.refine(isPageSize)
		.catch(DOMAIN_LIST_LIMIT_DEFAULT),
	...cursorSearchFields,
	/**
	 * Held to the lane's id shape, so a hand-edited product heals to no
	 * filter instead of an invalid_query.
	 */
	product: productIdSchema.optional().catch(undefined),
	/** "all" sends no status: the lane's active and inactive, not archived. */
	status: z
		.enum([...priceStatusSchema.options, "all"])
		.default("all")
		.catch("all"),
	type: z
		.enum([...priceTypeSchema.options, "all"])
		.default("all")
		.catch("all"),
	model: z
		.enum([...pricingModelSchema.options, "all"])
		.default("all")
		.catch("all"),
});

export type PricesSearch = z.infer<typeof pricesSearchSchema>;
export type PriceStatusFilter = PricesSearch["status"];
export type PriceTypeFilter = PricesSearch["type"];
export type PriceModelFilter = PricesSearch["model"];

/** The search a prices link starts from: first page, no filter. */
export const initialPricesSearch: PricesSearch = {
	limit: DOMAIN_LIST_LIMIT_DEFAULT,
	status: "all",
	type: "all",
	model: "all",
};

export const priceQueryFromSearch = (search: PricesSearch): PriceListQuery => {
	const query: PriceListQuery = {
		limit: search.limit,
		startingAfter: search.starting_after,
		endingBefore: search.ending_before,
	};
	if (search.product !== undefined) query.product = search.product;
	if (search.status !== "all") query.status = search.status;
	if (search.type !== "all") query.type = search.type;
	if (search.model !== "all") query.model = search.model;
	return query;
};
