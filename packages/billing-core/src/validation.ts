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

export function validateKenyanPhone(
	value: string,
	requiredMessage: string,
	invalidMessage: string,
): string | null {
	if (!value.trim()) return requiredMessage;
	return toKenyanPhoneNumber(value) ? null : invalidMessage;
}

const MPESA_NETWORK: DefaultNetworkId = "mpesa";
const AIRTEL_NETWORK: DefaultNetworkId = "airtel-money";

export function validateMobileMoneyPhone(
	value: string,
	network: string | null,
	requiredMessage: string,
	invalidMessage: string,
	kenyanPhoneMessage: string,
): string | null {
	if (network === MPESA_NETWORK)
		return validateKenyanPhone(value, requiredMessage, kenyanPhoneMessage);
	if (network === AIRTEL_NETWORK)
		return validateKenyanPhone(value, requiredMessage, invalidMessage);
	return validatePhone(value, requiredMessage, invalidMessage);
}

export function mobileMoneyPhoneNumber(
	value: string,
	network: string | null,
): string {
	return (
		(network === MPESA_NETWORK ? toKenyanPhoneNumber(value) : null) ??
		value.trim()
	);
}

/** Masks a phone number: "0712 345 678" → "0712 ···678". */
export function maskPhone(value: string): string {
	const compact = value.replace(/\s+/g, "");
	if (compact.length < 8) return compact;
	return `${compact.slice(0, 4)} ···${compact.slice(-3)}`;
}

/** True when a link target is an `http:` or `https:` URL or a path starting with a single `/`. */
export function isSafeHref(href: string): boolean {
	// oxlint-disable-next-line no-control-regex
	if (href !== href.trim() || /[\u0000-\u001f\u007f\\]/.test(href)) {
		return false;
	}
	if (href.startsWith("/")) return !href.startsWith("//");
	if (!/^https?:/i.test(href)) return false;
	return URL.canParse(href);
}
