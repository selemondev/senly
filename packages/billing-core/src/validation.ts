import { toKenyanPhoneNumber } from "@senly/shared";

import type { DefaultNetworkId } from "./networks";

const PHONE_PATTERN = /^[+\d\s]+$/;

/** Returns the message to show, or null when the email is acceptable. */
export function validateEmail(
	value: string,
	requiredMessage: string,
	invalidMessage: string,
): string | null {
	const trimmed = value.trim();
	if (!trimmed) return requiredMessage;
	const at = trimmed.indexOf("@");
	if (at < 1 || at !== trimmed.lastIndexOf("@") || /\s/.test(trimmed))
		return invalidMessage;
	const dot = trimmed.indexOf(".", at + 2);
	return dot < 0 || dot === trimmed.length - 1 ? invalidMessage : null;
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

export function validateMobileMoneyPhone(
	value: string,
	network: string | null,
	requiredMessage: string,
	invalidMessage: string,
	kenyanPhoneMessage: string,
): string | null {
	if (network === MPESA_NETWORK)
		return validateKenyanPhone(value, requiredMessage, kenyanPhoneMessage);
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
	if (!/^https?:\/\/[^/]/i.test(href)) return false;
	return URL.canParse(href);
}

const BLOCKED_SCHEMES = new Set([
	"javascript",
	"data",
	"vbscript",
	"file",
	"http",
	"blob",
	"about",
]);

/** True when a wallet link is an `https:` URL or a custom app scheme such as `wc:` or `metamask:`. */
export function isOpenableHref(href: string): boolean {
	// oxlint-disable-next-line no-control-regex
	if (/[\u0000-\u0020\u007f-\u009f\\]/.test(href)) return false;
	const match = /^([a-z][a-z0-9+.-]*):/i.exec(href);
	if (match === null) return false;
	const scheme = (match[1] ?? "").toLowerCase();
	if (scheme === "https") {
		return /^https:\/\/[^/]/i.test(href) && URL.canParse(href);
	}
	return !BLOCKED_SCHEMES.has(scheme);
}

/** The provider validates local prefixes. Keep international numbers intact. */
export function validatePortalPhone(
	value: string,
	requiredMessage: string,
	invalidMessage: string,
) {
	const digits = value.replace(/\s+/g, "");
	if (!digits) return requiredMessage;
	return /^\+?\d{7,15}$/.test(digits) ? null : invalidMessage;
}
