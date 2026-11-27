import { eventObjectSequenceSchema } from "./event-object-sequences";
import { eventSchema } from "./events";
import { vatBadDebtReliefSchema } from "./vat-bad-debt-reliefs";

export { eventObjectSequenceSchema } from "./event-object-sequences";
export { eventSchema } from "./events";
export { vatBadDebtReliefSchema } from "./vat-bad-debt-reliefs";

export const tables_2026_11_26 = {
	eventSchema,
	eventObjectSequenceSchema,
	vatBadDebtReliefSchema,
} as const;
