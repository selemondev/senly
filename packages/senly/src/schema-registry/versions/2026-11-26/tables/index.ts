import { eventSchema } from "./events";
import { operatorApprovalSchema } from "./operator-approvals";
import { paymentAttemptSchema } from "./payment-attempts";
import { paymentReceiptSchema } from "./payment-receipts";
import { providerNetworkHealthSchema } from "./provider-network-health";
import { refundPartySchema } from "./refund-parties";
import { refundSchema } from "./refunds";
import { sequenceSchema } from "./sequences";
import { vatBadDebtReliefSchema } from "./vat-bad-debt-reliefs";
import { x402PaymentSchema } from "./x402-payments";

export { eventSchema } from "./events";
export { operatorApprovalSchema } from "./operator-approvals";
export { paymentAttemptSchema } from "./payment-attempts";
export { paymentReceiptSchema } from "./payment-receipts";
export { providerNetworkHealthSchema } from "./provider-network-health";
export { refundPartySchema } from "./refund-parties";
export { refundSchema } from "./refunds";
export { sequenceSchema } from "./sequences";
export { vatBadDebtReliefSchema } from "./vat-bad-debt-reliefs";
export { x402PaymentSchema } from "./x402-payments";

export const tables_2026_11_26 = {
	eventSchema,
	operatorApprovalSchema,
	paymentAttemptSchema,
	paymentReceiptSchema,
	providerNetworkHealthSchema,
	refundPartySchema,
	refundSchema,
	sequenceSchema,
	vatBadDebtReliefSchema,
	x402PaymentSchema,
} as const;
