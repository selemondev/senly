import type { Where } from "@/core/types/db/adapter";
import type { DbPrice } from "@/core/types/db/schema/db";

export type PriceAvailability = "available" | "archived" | "inactive";

export const priceAvailability = (
	price: DbPrice | { active: boolean; archived_at: Date | number | null },
): PriceAvailability => {
	if (price.archived_at) return "archived";
	return price.active ? "available" : "inactive";
};

export const availablePriceWhere: readonly Where[] = [
	{ field: "archived_at", value: null },
	{ field: "active", value: true },
];
