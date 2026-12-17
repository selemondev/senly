import type { InternalAdapter } from "@/core/types/context";

export const findProductIdsForLineItems = async (
	internalAdapter: Pick<InternalAdapter, "findPriceById">,
	lineItems: ReadonlyArray<{ price_id: string }>,
): Promise<string[]> => {
	const productIds = new Set<string>();
	for (const lineItem of lineItems) {
		const price = await internalAdapter.findPriceById(lineItem.price_id, {
			includeArchived: true,
		});
		if (price) productIds.add(price.product_id);
	}
	return [...productIds];
};
