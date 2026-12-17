export const KENYAN_PHONE_PATTERN = /^\+254(?:7\d|1[0-4])\d{7}$/;

export const KENYAN_PHONE_MESSAGE =
	"Enter a Kenyan mobile number as +254 followed by 9 digits";

export const E164_PHONE_PATTERN = /^\+[1-9]\d{6,14}$/;

export const E164_PHONE_MESSAGE =
	"Enter a phone number in E.164 format (e.g. +254712345678 or +14155552671)";

export function toKenyanPhoneNumber(value: string): string | null {
	const match = /^(?:0|\+?254)(\d{9})$/.exec(value.replace(/\s+/g, ""));
	if (!match) return null;
	const phone = `+254${match[1]}`;
	return KENYAN_PHONE_PATTERN.test(phone) ? phone : null;
}
