import { toKenyanPhoneNumber } from "@senly/shared";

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

/** "0712 345 678" → "0712 ···678", enough for the customer to recognise the phone being prompted. */
export function maskPhone(value: string): string {
	const compact = value.replace(/\s+/g, "");
	if (compact.length < 8) return compact;
	return `${compact.slice(0, 4)} ···${compact.slice(-3)}`;
}
