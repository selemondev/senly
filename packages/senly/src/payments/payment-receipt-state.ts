import * as z from "zod";

const receiptVerificationSchema = z.object({
	verification: z.unknown().optional(),
	incoming: z.unknown().optional(),
});

export type ReceiptLinks = {
	matched_invoice_id: string | null;
	payment_intent_id: string | null;
	raw: unknown;
};

export const isUnverifiedPaymentReceipt = (
	receipt: Pick<ReceiptLinks, "raw">,
): boolean => {
	const raw = receiptVerificationSchema.safeParse(receipt.raw).data;
	return Boolean(raw?.verification) || raw?.incoming !== undefined;
};

export const isReceiptSettled = (
	receipt: Pick<ReceiptLinks, "matched_invoice_id" | "raw">,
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
