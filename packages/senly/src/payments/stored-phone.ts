import { E164_PHONE_PATTERN, toKenyanPhoneNumber } from "@senly/shared";

// November records can contain a local number or country-code digits without "+".
export function storedPhone(value: string) {
	const compact = value.replace(/\s+/g, "");
	const international = compact.startsWith("+") ? compact : `+${compact}`;
	if (E164_PHONE_PATTERN.test(international)) return international;
	return toKenyanPhoneNumber(compact);
}

export function displayPhoneDigits(value: string) {
	const digits = value.replace(/\D/g, "");
	return digits.startsWith("254") && toKenyanPhoneNumber(digits)
		? `0${digits.slice(3)}`
		: digits;
}
