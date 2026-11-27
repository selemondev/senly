import { eventObjectSequenceSchema } from "./event-object-sequences";
import { eventSchema } from "./events";
import { paymentAttemptSchema } from "./payment-attempts";
import { paymentReceiptSchema } from "./payment-receipts";
import { providerNetworkHealthSchema } from "./provider-network-health";
import { refundPartySchema } from "./refund-parties";
import { vatBadDebtReliefSchema } from "./vat-bad-debt-reliefs";

export { eventObjectSequenceSchema } from "./event-object-sequences";
export { eventSchema } from "./events";
export { paymentAttemptSchema } from "./payment-attempts";
export { paymentReceiptSchema } from "./payment-receipts";
export { providerNetworkHealthSchema } from "./provider-network-health";
export { refundPartySchema } from "./refund-parties";
export { vatBadDebtReliefSchema } from "./vat-bad-debt-reliefs";

export const tables_2026_11_26 = {
	eventSchema,
	eventObjectSequenceSchema,
	paymentAttemptSchema,
	paymentReceiptSchema,
	providerNetworkHealthSchema,
	refundPartySchema,
	vatBadDebtReliefSchema,
} as const;
