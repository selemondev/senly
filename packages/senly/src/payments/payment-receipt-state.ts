import * as z from "zod";

const receiptVerificationSchema = z.object({ verification: z.unknown() });

export type ReceiptLinks = {
	matched_invoice_id: string | null;
	payment_intent_id: string | null;
	raw: unknown;
};

export const isUnverifiedPaymentReceipt = (
	receipt: Pick<ReceiptLinks, "raw">,
): boolean =>
	Boolean(receiptVerificationSchema.safeParse(receipt.raw).data?.verification);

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
