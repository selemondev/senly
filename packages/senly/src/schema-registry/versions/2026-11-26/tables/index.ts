import { auditLogSchema } from "./audit-logs";
import { benefitGrantSchema } from "./benefit-grants";
import { eventSchema } from "./events";
import { operatorApprovalSchema } from "./operator-approvals";
import { paymentAttemptSchema } from "./payment-attempts";
import { paymentReceiptSchema } from "./payment-receipts";
import { providerNetworkHealthSchema } from "./provider-network-health";
import { refundSchema } from "./refunds";
import { sequenceSchema } from "./sequences";
import { subscriptionSeatSchema } from "./subscription-seats";
import { vatBadDebtReliefSchema } from "./vat-bad-debt-reliefs";
import { x402PaymentSchema } from "./x402-payments";

export { auditLogSchema } from "./audit-logs";
export { benefitGrantSchema } from "./benefit-grants";
export { eventSchema } from "./events";
export { operatorApprovalSchema } from "./operator-approvals";
export { paymentAttemptSchema } from "./payment-attempts";
export { paymentReceiptSchema } from "./payment-receipts";
export { providerNetworkHealthSchema } from "./provider-network-health";
export { refundSchema } from "./refunds";
export { sequenceSchema } from "./sequences";
export { subscriptionSeatSchema } from "./subscription-seats";
export { vatBadDebtReliefSchema } from "./vat-bad-debt-reliefs";
export { x402PaymentSchema } from "./x402-payments";

export const tables_2026_11_26 = {
	auditLogSchema,
	benefitGrantSchema,
	eventSchema,
	operatorApprovalSchema,
	paymentAttemptSchema,
	paymentReceiptSchema,
	providerNetworkHealthSchema,
	refundSchema,
	sequenceSchema,
	subscriptionSeatSchema,
	vatBadDebtReliefSchema,
	x402PaymentSchema,
} as const;
