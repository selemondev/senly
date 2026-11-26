import type { ProviderPayer } from "@/core/payments/contract/network";
import { MASK, maskPhoneNumber } from "@/core/payments/progress-events";

export type PayerIdentifierType = ProviderPayer["type"];

export type PayerIdentifier = { type: PayerIdentifierType; value: string };

const ADDRESS_HEAD = 6;
const ADDRESS_TAIL = 4;

export const phonePayer = (value: string): PayerIdentifier => ({
	type: "phone",
	value,
});

export const phoneNumberOfPayer = (payer: {
	payer_type?: string | null;
	payer_identifier?: string | null;
}): string | null =>
	payer.payer_type === "phone" && payer.payer_identifier
		? payer.payer_identifier
		: null;

export const payerFits = (
	payer: PayerIdentifier,
	rule: ProviderPayer,
): boolean =>
	rule.type === "phone"
		? payer.type === "phone" &&
			rule.prefixes.some((prefix) => payer.value.startsWith(prefix))
		: payer.type === "address";

export const maskPayer = (payer: PayerIdentifier): string => {
	if (payer.type === "phone") return maskPhoneNumber(payer.value);
	return payer.value.length <= ADDRESS_HEAD + ADDRESS_TAIL
		? MASK
		: `${payer.value.slice(0, ADDRESS_HEAD)}${MASK}${payer.value.slice(-ADDRESS_TAIL)}`;
};

export const payerDisplayOf = (payer: {
	payer_type?: string | null;
	payer_identifier?: string | null;
}): { type: PayerIdentifierType; display: string } | null => {
	if (
		(payer.payer_type !== "phone" && payer.payer_type !== "address") ||
		!payer.payer_identifier
	) {
		return null;
	}
	return {
		type: payer.payer_type,
		display: maskPayer({
			type: payer.payer_type,
			value: payer.payer_identifier,
		}),
	};
};
