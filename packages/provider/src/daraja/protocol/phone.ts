import { createHash } from "node:crypto";

import { ApiError, paymentErrorDefinitionFor } from "@senly/errors";

import { MPESA_ERROR_SOURCE } from "../errors";
import { SHORT_CODE } from "./settings";

const NOT_A_MOBILE_NUMBER_MESSAGE =
	"The phone number is not a Kenyan M-PESA mobile number.";

const KENYAN_MOBILE_DIGITS = /^254(?:7\d|1[0-4])\d{7}$/;

export const tryNormalizePhoneNumber = (phoneNumber: string): string | null => {
	const compact = phoneNumber.replace(/[\s\-.()]/g, "");
	if (!/^\+?\d+$/.test(compact)) return null;

	let digits = compact.startsWith("+") ? compact.slice(1) : compact;

	if (digits.startsWith("0")) {
		digits = `254${digits.slice(1)}`;
	} else if (digits.length === 9) {
		digits = `254${digits}`;
	}

	return KENYAN_MOBILE_DIGITS.test(digits) ? digits : null;
};

const canonicalMaskedMsisdn = (displayedNumber: string) => {
	const compact = displayedNumber.replace(/[^0-9*]/g, "");
	if (/^0[17][0-9*]{8}$/.test(compact)) return `254${compact.slice(1)}`;
	if (/^[17][0-9*]{8}$/.test(compact)) return `254${compact}`;
	return compact;
};

const MSISDN_DIGITS = 12;
const MSISDN_COUNTRY_PREFIX_LENGTH = 3;
const MIN_MATCHED_SUBSCRIBER_DIGITS = 3;

export const comparePhones = (
	shownPhone: string | null | undefined,
	otherPhone: string | null | undefined,
): "match" | "mismatch" | "unknown" => {
	const displayedNumber = canonicalMaskedMsisdn(shownPhone?.trim() ?? "");
	const comparisonNumber = canonicalMaskedMsisdn(otherPhone?.trim() ?? "");
	if (
		displayedNumber.length !== MSISDN_DIGITS ||
		comparisonNumber.length !== MSISDN_DIGITS
	) {
		return "unknown";
	}
	let matchedSubscriberDigits = 0;
	for (let digitIndex = 0; digitIndex < MSISDN_DIGITS; digitIndex += 1) {
		if (
			displayedNumber[digitIndex] === "*" ||
			comparisonNumber[digitIndex] === "*"
		)
			continue;
		if (displayedNumber[digitIndex] !== comparisonNumber[digitIndex]) {
			return "mismatch";
		}
		if (digitIndex >= MSISDN_COUNTRY_PREFIX_LENGTH) {
			matchedSubscriberDigits += 1;
		}
	}
	if (matchedSubscriberDigits < MIN_MATCHED_SUBSCRIBER_DIGITS) {
		return "unknown";
	}
	return "match";
};

export const maskedPhoneMatches = (
	shownPhone: string | null | undefined,
	otherPhone: string | null | undefined,
): boolean => comparePhones(shownPhone, otherPhone) === "match";

export const hashedMsisdnMatches = (
	hash: string,
	phone: string,
): "match" | "mismatch" | "unknown" => {
	const full = tryNormalizePhoneNumber(phone);
	if (!full || /[*]/.test(phone)) return "unknown";
	return createHash("sha256").update(full).digest("hex") === hash.toLowerCase()
		? "match"
		: "mismatch";
};

export const normalizePhoneNumber = (phoneNumber: string): string => {
	const normalized = tryNormalizePhoneNumber(phoneNumber);
	if (normalized) return normalized;

	const definition = paymentErrorDefinitionFor(
		"invalid_phone_number",
		MPESA_ERROR_SOURCE,
	);
	const error = new ApiError(
		NOT_A_MOBILE_NUMBER_MESSAGE,
		definition.code,
		400,
		{
			type: definition.type,
			action: definition.action,
			url: definition.url,
		},
	);
	error.guidance = { action: definition.action, agent: definition.agent };
	throw error;
};

export const tryNormalizeShortCode = (
	value: string | number,
): string | null => {
	const shortCode = String(value).trim();
	return SHORT_CODE.test(shortCode) ? shortCode : null;
};

export const normalizeShortCode = (value: string | number): string => {
	const shortCode = tryNormalizeShortCode(value);
	if (!shortCode) {
		throw new Error(
			"Invalid Daraja short code. Expected a 5-9 digit shortcode.",
		);
	}

	return shortCode;
};
