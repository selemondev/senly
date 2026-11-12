export const KENYAN_PHONE_PATTERN = /^\+254(?:7\d|1[0-4])\d{7}$/;

export const KENYAN_PHONE_MESSAGE =
	"Enter a Kenyan mobile number as +254 followed by 9 digits";

export function toKenyanPhoneNumber(value: string): string | null {
	const match = /^(?:0|\+?254)(\d{9})$/.exec(value.replace(/\s+/g, ""));
	if (!match) return null;
	const phone = `+254${match[1]}`;
	return KENYAN_PHONE_PATTERN.test(phone) ? phone : null;
}
