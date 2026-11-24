export type ReceiptLinks = {
	matched_invoice_id: string | null;
	payment_intent_id: string | null;
	raw_payload: unknown;
};

export const isUnverifiedPaymentReceipt = (
	receipt: Pick<ReceiptLinks, "raw_payload">,
): boolean =>
	Boolean(
		// SAFETY: payment_receipts.raw_payload is a JSON object column or null.
		(receipt.raw_payload as Record<string, unknown> | null)?.verification,
	);

export const isReceiptSettled = (
	receipt: Pick<ReceiptLinks, "matched_invoice_id" | "raw_payload">,
): boolean =>
	Boolean(receipt.matched_invoice_id) || !isUnverifiedPaymentReceipt(receipt);

export const isClaimableReceipt = (receipt: ReceiptLinks): boolean =>
	!receipt.payment_intent_id &&
	!receipt.matched_invoice_id &&
	!isUnverifiedPaymentReceipt(receipt);

export const paymentReceiptStatusOf = (
	receipt: ReceiptLinks,
): "DETECTED" | "SETTLED" | "UNMATCHED" =>
	receipt.payment_intent_id || receipt.matched_invoice_id
		? "SETTLED"
		: isUnverifiedPaymentReceipt(receipt)
			? "DETECTED"
			: "UNMATCHED";
