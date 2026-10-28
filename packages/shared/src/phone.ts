/** The phone number shape Senly's API accepts: +254 followed by 9 digits. */
export const KENYAN_PHONE_PATTERN = /^\+254\d{9}$/;

export const KENYAN_PHONE_MESSAGE =
	"Enter a Kenyan number as +254 followed by 9 digits";

/** "0712 345 678", "254712345678" or "+254 712 345 678" → "+254712345678"; null for anything else. */
export function toKenyanPhoneNumber(value: string): string | null {
	const match = /^(?:0|\+?254)(\d{9})$/.exec(value.replace(/\s+/g, ""));
	return match ? `+254${match[1]}` : null;
}
