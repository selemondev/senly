import * as z from "zod";

export const SORT_ORDERS = ["desc", "asc"] as const;

export type SortOrder = (typeof SORT_ORDERS)[number];

export const SORT_ORDER_DEFAULT: SortOrder = "desc";

export const isSortOrder = (value: unknown): value is SortOrder =>
	SORT_ORDERS.some((order) => order === value);

export const orderSearchField = z.enum(SORT_ORDERS).optional().catch(undefined);

export const orderParam = (order: SortOrder): SortOrder | undefined =>
	order === SORT_ORDER_DEFAULT ? undefined : order;

export const facetSearchField = <T extends z.ZodType>(value: T) =>
	z
		.union([z.array(value).min(1), value.transform((single) => [single])])
		.optional()
		.catch(undefined);
