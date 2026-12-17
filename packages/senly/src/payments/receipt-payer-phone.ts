import { MASK, maskPhoneNumber } from "@/core/payments/progress-events";
import { tryNormalizePhoneNumber } from "@/core/providers/daraja/utils";

export { tryNormalizePhoneNumber };

type ReceiptPayerPhone = {
	normalized_payer_phone_number: string | null;
	payer_is_masked: boolean;
};

export const receiptPayerFitsIntentPhone = (
	receipt: ReceiptPayerPhone,
	intentPhone: string | null,
	mode: "strict" | "lenient" = "strict",
): boolean => {
	if (receipt.normalized_payer_phone_number) {
		return (
			receipt.normalized_payer_phone_number ===
			(intentPhone ? tryNormalizePhoneNumber(intentPhone) : null)
		);
	}
	return mode === "lenient" || !receipt.payer_is_masked;
};

const STAR_MASKED_PHONE = /^\+?[\d*]*\*[\d*]*$/;

export const redactMaskedPayerPhone = (value: string): string =>
	STAR_MASKED_PHONE.test(value) ? value : MASK;

export const receiptPayerPhoneDisplay = (receipt: {
	payer_phone_number: string | null;
	normalized_payer_phone_number: string | null;
	payer_is_masked: boolean;
}): string => {
	const raw = receipt.payer_phone_number ?? "";
	if (raw === "" && !receipt.normalized_payer_phone_number) return "";
	return receipt.payer_is_masked
		? redactMaskedPayerPhone(raw)
		: maskPhoneNumber(receipt.normalized_payer_phone_number ?? raw);
};
