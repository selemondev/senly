import {
	maskedPhoneMatches,
	tryNormalizePhoneNumber,
} from "@/core/providers/daraja/utils";

type ReceiptPayerPhone = {
	payer_phone_number: string | null;
	normalized_payer_phone_number: string | null;
	payer_phone_number_is_masked: boolean;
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
	if (!receipt.payer_phone_number_is_masked) return true;
	return mode === "lenient"
		? true
		: maskedPhoneMatches(receipt.payer_phone_number, intentPhone);
};
