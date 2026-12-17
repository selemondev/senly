import { randomInt } from "node:crypto";

export const LICENSE_KEY_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const LICENSE_KEY_SEGMENT_LENGTH = 6;
export const LICENSE_KEY_SEGMENT_COUNT = 3;
export const DEFAULT_LICENSE_KEY_PREFIX = "SENLY";
const DISPLAY_KEY_MAX_LENGTH = 64;

export const randomLicenseSegment = (
	length: number = LICENSE_KEY_SEGMENT_LENGTH,
): string => {
	let out = "";
	for (let i = 0; i < length; i++) {
		out += LICENSE_KEY_ALPHABET[randomInt(LICENSE_KEY_ALPHABET.length)];
	}
	return out;
};

export const generateLicenseKey = (
	prefix: string = DEFAULT_LICENSE_KEY_PREFIX,
): string => {
	const segments = Array.from({ length: LICENSE_KEY_SEGMENT_COUNT }, () =>
		randomLicenseSegment(),
	);
	return `${prefix}-${segments.join("-")}`;
};

export const maskLicenseKey = (key: string): string => {
	const parts = key.split("-");
	if (parts.length <= 2) return key.slice(0, DISPLAY_KEY_MAX_LENGTH);

	const [prefix, first, ...rest] = parts;
	const masked = rest.map((segment) => "•".repeat(segment.length));
	const display = [prefix, first, ...masked].join("-");
	return display.length > DISPLAY_KEY_MAX_LENGTH
		? display.slice(0, DISPLAY_KEY_MAX_LENGTH)
		: display;
};

const licenseKeyPattern = new RegExp(
	`^[A-Z0-9]+(?:-[${LICENSE_KEY_ALPHABET}]{${LICENSE_KEY_SEGMENT_LENGTH}}){${LICENSE_KEY_SEGMENT_COUNT}}$`,
);

export const isValidLicenseKeyFormat = (key: string): boolean =>
	licenseKeyPattern.test(key);
