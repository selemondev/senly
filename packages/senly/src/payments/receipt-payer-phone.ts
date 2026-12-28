import { MASK, maskPhoneNumber } from "@/core/payments/progress-events";

import { storedPhone } from "./stored-phone";
const tryNormalizePhoneNumber = (phone: string) =>
	storedPhone(phone)?.slice(1) ?? null;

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
		const actual = storedPhone(receipt.normalized_payer_phone_number);
		return (
			actual !== null &&
			intentPhone !== null &&
			actual === storedPhone(intentPhone)
		);
	}
	return mode === "lenient" || !receipt.payer_is_masked;
};

export const redactMaskedPayerPhone = (value: string): string => {
	let hasStar = false;
	const start = value.startsWith("+") ? 1 : 0;
	for (let i = start; i < value.length; i++) {
		const char = value.charAt(i);
		if (char === "*") hasStar = true;
		else if (char < "0" || char > "9") return MASK;
	}
	return hasStar ? value : MASK;
};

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
