import { createHmac } from "node:crypto";

import type { ProviderPayer } from "@/core/payments/contract/network";
import { MASK, maskPhoneNumber } from "@/core/payments/progress-events";
import { deriveInstanceKey } from "@/core/security/instance-key";

export type PayerIdentifierType = ProviderPayer["type"];

export type PayerIdentifier = { type: PayerIdentifierType; value: string };

const ADDRESS_HEAD = 6;
const ADDRESS_TAIL = 4;

export const phonePayer = (value: string): PayerIdentifier => ({
	type: "phone",
	value,
});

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

export const payerHash = (
	instanceSecret: string,
	payer: PayerIdentifier,
): string =>
	createHmac("sha256", deriveInstanceKey(instanceSecret, "payer-identifier"))
		.update(`${payer.type}:${payer.value}`)
		.digest("hex");
