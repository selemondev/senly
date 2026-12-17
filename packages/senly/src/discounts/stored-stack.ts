import * as z from "zod";

import { addPrefix, stripPrefix } from "@/core/db/utils";

const additionalSessionDiscountsSchema = z.array(
	z.object({ discount_id: z.uuid(), discount_code_id: z.uuid().nullable() }),
);

const additionalDiscountIdsSchema = z.array(z.uuid());

export type SessionDiscountRef = {
	discount_id: string;
	discount_code_id: string | null;
};

type SessionDiscountRow = {
	discount_id?: string | null;
	discount_code_id?: string | null;
	additional_discounts?: unknown;
};

export const sessionDiscountRefs = (
	row: SessionDiscountRow,
): SessionDiscountRef[] => [
	...(row.discount_id
		? [
				{
					discount_id: addPrefix("discounts", row.discount_id),
					discount_code_id: row.discount_code_id
						? addPrefix("discount_codes", row.discount_code_id)
						: null,
				},
			]
		: []),
	...additionalSessionDiscountsSchema
		.parse(row.additional_discounts ?? [])
		.map((entry) => ({
			discount_id: addPrefix("discounts", entry.discount_id),
			discount_code_id: entry.discount_code_id
				? addPrefix("discount_codes", entry.discount_code_id)
				: null,
		})),
];

export const additionalSessionDiscountsColumn = (
	refs: readonly SessionDiscountRef[],
): SessionDiscountRef[] =>
	refs.map((ref) => ({
		discount_id: stripPrefix(ref.discount_id),
		discount_code_id: ref.discount_code_id
			? stripPrefix(ref.discount_code_id)
			: null,
	}));

export const subscriptionDiscountIds = (row: {
	discount_id?: string | null;
	additional_discount_ids?: unknown;
}): string[] => [
	...(row.discount_id ? [row.discount_id] : []),
	...additionalDiscountIdsSchema.parse(row.additional_discount_ids ?? []),
];

export const additionalDiscountIdsColumn = (ids: readonly string[]): string[] =>
	ids.map(stripPrefix);

export const sameDiscountStack = (
	row: SessionDiscountRow,
	expectedIds: readonly string[],
): boolean => {
	const current = sessionDiscountRefs(row).map((ref) =>
		stripPrefix(ref.discount_id),
	);
	return (
		current.length === expectedIds.length &&
		current.every((id, index) => id === stripPrefix(expectedIds[index] ?? ""))
	);
};

export const requestedDiscountIds = (input: {
	discount_id?: string | null | undefined;
	discounts?: ReadonlyArray<{ discount_id: string }> | undefined;
}): string[] | undefined => {
	if (input.discounts !== undefined) {
		return input.discounts.map((entry) => entry.discount_id);
	}
	if (input.discount_id === undefined) return undefined;
	return input.discount_id === null ? [] : [input.discount_id];
};
