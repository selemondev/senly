import { toKenyanPhoneNumber } from "@senly/shared";

import type { DefaultNetworkId } from "./networks";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_PATTERN = /^[+\d\s]+$/;

/** Returns the message to show, or null when the email is acceptable. */
export function validateEmail(
	value: string,
	requiredMessage: string,
	invalidMessage: string,
): string | null {
	const trimmed = value.trim();
	if (!trimmed) return requiredMessage;
	if (!EMAIL_PATTERN.test(trimmed)) return invalidMessage;
	return null;
}

/** Returns the message to show, or null when the phone is acceptable. */
export function validatePhone(
	value: string,
	requiredMessage: string,
	invalidMessage: string,
): string | null {
	const trimmed = value.trim();
	if (!trimmed) return requiredMessage;
	if (!PHONE_PATTERN.test(trimmed) || !/\d/.test(trimmed))
		return invalidMessage;
	return null;
}

/** Returns the message to show, or null when the phone is a Kenyan number Senly's API accepts. */
export function validateKenyanPhone(
	value: string,
	requiredMessage: string,
	invalidMessage: string,
): string | null {
	if (!value.trim()) return requiredMessage;
	return toKenyanPhoneNumber(value) ? null : invalidMessage;
}

/** Senly's payment API takes M-Pesa payments from Kenyan numbers only. */
const MPESA_NETWORK: DefaultNetworkId = "mpesa";

/** Returns the message to show, or null when the phone can be prompted on `network`. */
export function validateMobileMoneyPhone(
	value: string,
	network: string | null,
	requiredMessage: string,
	invalidMessage: string,
	kenyanPhoneMessage: string,
): string | null {
	return network === MPESA_NETWORK
		? validateKenyanPhone(value, requiredMessage, kenyanPhoneMessage)
		: validatePhone(value, requiredMessage, invalidMessage);
}

/** The number to hand over for `network`: +254 followed by 9 digits for M-Pesa, otherwise trimmed. */
export function mobileMoneyPhoneNumber(
	value: string,
	network: string | null,
): string {
	return (
		(network === MPESA_NETWORK ? toKenyanPhoneNumber(value) : null) ??
		value.trim()
	);
}

/** "0712 345 678" → "0712 ···678", enough for the customer to recognise the phone being prompted. */
export function maskPhone(value: string): string {
	const compact = value.replace(/\s+/g, "");
	if (compact.length < 8) return compact;
	return `${compact.slice(0, 4)} ···${compact.slice(-3)}`;
}
