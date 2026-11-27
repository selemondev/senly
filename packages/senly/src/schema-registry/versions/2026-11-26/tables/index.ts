import { eventObjectSequenceSchema } from "./event-object-sequences";
import { eventSchema } from "./events";
import { providerNetworkHealthSchema } from "./provider-network-health";
import { vatBadDebtReliefSchema } from "./vat-bad-debt-reliefs";

export { eventObjectSequenceSchema } from "./event-object-sequences";
export { eventSchema } from "./events";
export { providerNetworkHealthSchema } from "./provider-network-health";
export { vatBadDebtReliefSchema } from "./vat-bad-debt-reliefs";

export const tables_2026_11_26 = {
	eventSchema,
	eventObjectSequenceSchema,
	providerNetworkHealthSchema,
	vatBadDebtReliefSchema,
} as const;
