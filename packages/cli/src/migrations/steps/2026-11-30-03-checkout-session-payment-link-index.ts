import { onlineIndexStep } from "./online-index";

export const checkoutSessionPaymentLinkIndex = onlineIndexStep({
	id: "2026-11-30-03-checkout-session-payment-link-index",
	table: "checkout_sessions",
	index: "checkout_session_payment_link_idx",
	columns: ["payment_link_id", "status", "expires_at"],
});
