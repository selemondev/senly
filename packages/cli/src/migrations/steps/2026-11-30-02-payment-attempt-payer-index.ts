import { onlineIndexStep } from "./online-index";

export const paymentAttemptPayerIndex = onlineIndexStep({
	id: "2026-11-30-02-payment-attempt-payer-index",
	table: "payment_attempts",
	index: "payment_attempt_payer_created_idx",
	columns: ["payer_identifier", "payer_type", "created_at"],
});
