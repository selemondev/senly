import * as z from "zod";

import {
	DOMAIN_LIST_LIMIT_DEFAULT,
	priceStatusSchema,
	priceTypeSchema,
	pricingModelSchema,
	productIdSchema,
} from "../../../../src/lanes/domain/contract";
import type { PriceListQueryInput } from "../../../../src/lanes/domain/contract";
import {
	facetSearchField,
	orderSearchField,
} from "../../components/data-table/search-fields";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

export const pricesSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	product: productIdSchema.optional().catch(undefined),
	status: facetSearchField(priceStatusSchema),
	type: facetSearchField(priceTypeSchema),
	model: facetSearchField(pricingModelSchema),
	order: orderSearchField,
});

export type PricesSearch = z.infer<typeof pricesSearchSchema>;

export const initialPricesSearch: PricesSearch = {
	limit: DOMAIN_LIST_LIMIT_DEFAULT,
};

export const priceQueryFromSearch = (
	search: PricesSearch,
): PriceListQueryInput => {
	const query: PriceListQueryInput = {
		limit: search.limit,
		startingAfter: search.starting_after,
		endingBefore: search.ending_before,
	};
	if (search.product !== undefined) query.product = search.product;
	if (search.status !== undefined) query.status = search.status;
	if (search.type !== undefined) query.type = search.type;
	if (search.model !== undefined) query.model = search.model;
	if (search.order !== undefined) query.order = search.order;
	return query;
};
