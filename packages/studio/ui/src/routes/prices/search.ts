import * as z from "zod";

import {
	DOMAIN_LIST_LIMIT_DEFAULT,
	priceStatusSchema,
	priceTypeSchema,
	pricingModelSchema,
	productIdSchema,
} from "../../../../src/lanes/domain/contract";
import type { PriceListQuery } from "../../../../src/lanes/domain/contract";

/**
 * The prices list keeps its whole state in the URL — page size, the cursor
 * on screen, the trail of cursors behind it and the four filters. A shared
 * link reproduces the exact page; a reload does not throw the reader to page
 * one.
 *
 * Every field self-heals with `.catch(...)`: a hand-edited URL degrades to
 * the first unfiltered page rather than an error boundary. The paging model
 * is the customers list's exactly; see `routes/customers/search.ts` for why
 * the way back is a trail of cursors rather than a reverse cursor.
 */
export const PAGE_SIZES = [25, 50, 100] as const;

const isPageSize = (value: number): boolean =>
	PAGE_SIZES.some((size) => size === value);

/** Repeated `trail` params arrive as an array; a single one as a string. */
const toCursorTrail = (value: unknown): string[] => {
	const raw = Array.isArray(value) ? value : [value];
	const trail: string[] = [];
	for (const item of raw) {
		if (typeof item === "string" && item !== "") trail.push(item);
	}
	return trail;
};

export const pricesSearchSchema = z.object({
	// Held to the picker's sizes, not the lane's range: a limit the select
	// has no item for would leave it showing nothing.
	limit: z.coerce
		.number()
		.int()
		.refine(isPageSize)
		.catch(DOMAIN_LIST_LIMIT_DEFAULT),
	/** Cursor of the page on screen: rows older than this id. */
	ending_before: z.string().min(1).optional().catch(undefined),
	/** Cursors of the pages behind this one, oldest hop first. */
	trail: z.preprocess(toCursorTrail, z.array(z.string())).catch([]),
	/** Forwarded, never produced by the pager: "rows newer than this id". */
	starting_after: z.string().min(1).optional().catch(undefined),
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
	trail: [],
	status: "all",
	type: "all",
	model: "all",
};

/** Turn the validated search into the wire query the lane's list route reads. */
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
