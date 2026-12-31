import { createHash } from "node:crypto";

import { ApiError, paymentErrorDefinitionFor } from "@senly/errors";
import type { JSONType as JsonValue } from "zod";

import type { Money, PaymentMoney } from "../../contract";
import { MPESA_ERROR_SOURCE } from "../errors";
import { SHORT_CODE } from "./settings";

export const KES_MINOR_UNITS_PER_SHILLING = 100;

export const MAX_TRANSACTION_MINOR_UNITS =
	250_000 * KES_MINOR_UNITS_PER_SHILLING;

export const minorUnitsToShillings = (minorUnits: number): number =>
	Math.ceil(minorUnits / KES_MINOR_UNITS_PER_SHILLING);

export const shillingsToMinorUnits = (shillings: number): number =>
	Math.round(shillings * KES_MINOR_UNITS_PER_SHILLING);

export const isWholeShillingAmount = (minorUnits: number): boolean =>
	Number.isSafeInteger(minorUnits) &&
	minorUnits % KES_MINOR_UNITS_PER_SHILLING === 0;

export const validPaybillAmount = (amount: bigint) =>
	amount > 0n &&
	amount <= BigInt(MAX_TRANSACTION_MINOR_UNITS) &&
	amount % BigInt(KES_MINOR_UNITS_PER_SHILLING) === 0n;

export function validTransaction(value: PaymentMoney): value is Money<"KES"> {
	const { amount, currency } = value;
	return (
		currency === "KES" &&
		amount > 0 &&
		amount <= MAX_TRANSACTION_MINOR_UNITS &&
		isWholeShillingAmount(amount)
	);
}

export const minorUnitsToShillingText = (minorUnits: number): string =>
	isWholeShillingAmount(minorUnits)
		? String(minorUnits / KES_MINOR_UNITS_PER_SHILLING)
		: (minorUnits / KES_MINOR_UNITS_PER_SHILLING).toFixed(2);

export const quantizeToShillingMinorUnits = (minorUnits: number): number =>
	shillingsToMinorUnits(minorUnitsToShillings(minorUnits));

export const refuseAmountNotWholeShillings = (
	minorUnits: number,
	subject = "Amount",
): void => {
	if (!isWholeShillingAmount(minorUnits)) {
		throw new ApiError(
			`${subject} is ${minorUnits} minor units (KES ${minorUnitsToShillingText(minorUnits)}), but M-PESA charges whole shillings; use a multiple of ${KES_MINOR_UNITS_PER_SHILLING} minor units`,
			"INVALID_AMOUNT",
			400,
			{ param: "amount", amount: minorUnits },
		);
	}
};

export const minorUnitsToWholeShillings = (minorUnits: number): number => {
	refuseAmountNotWholeShillings(minorUnits);
	return minorUnits / KES_MINOR_UNITS_PER_SHILLING;
};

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

const NAIROBI_OFFSET_MS = 3 * 60 * 60 * 1000;

const COMPACT = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/;
const SPACED = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?$/;
const HAS_ZONE = /(?:Z|[+-]\d{2}:?\d{2})$/i;

const nairobiToEpochMs = (parts: RegExpMatchArray): number => {
	const [, year, month, day, hours, minutes, seconds] = parts.map(Number);
	const at =
		Date.UTC(
			year ?? 0,
			(month ?? 1) - 1,
			day ?? 1,
			hours ?? 0,
			minutes ?? 0,
			seconds ?? 0,
		) - NAIROBI_OFFSET_MS;
	return formatTimestamp(at) === parts.slice(1).join("") ? at : Number.NaN;
};

export const parseTimestampSeconds = (value: string): number => {
	const parts = value.trim().match(COMPACT);
	const at = parts && nairobiToEpochMs(parts);
	if (at === null || !Number.isFinite(at))
		throw new Error("Invalid Daraja timestamp.");
	return Math.floor(at / 1000);
};

export const formatTimestamp = (epochMs: number): string => {
	const nairobiTime = new Date(epochMs + NAIROBI_OFFSET_MS);
	const twoDigits = (value: number) => String(value).padStart(2, "0");
	return (
		`${nairobiTime.getUTCFullYear()}${twoDigits(nairobiTime.getUTCMonth() + 1)}${twoDigits(nairobiTime.getUTCDate())}` +
		`${twoDigits(nairobiTime.getUTCHours())}${twoDigits(nairobiTime.getUTCMinutes())}${twoDigits(nairobiTime.getUTCSeconds())}`
	);
};

export const formatPullWindowDate = (epochMs: number): string => {
	const nairobiTime = new Date(epochMs + NAIROBI_OFFSET_MS);
	const twoDigits = (value: number) => String(value).padStart(2, "0");
	return (
		`${nairobiTime.getUTCFullYear()}-${twoDigits(nairobiTime.getUTCMonth() + 1)}-${twoDigits(nairobiTime.getUTCDate())} ` +
		`${twoDigits(nairobiTime.getUTCHours())}:${twoDigits(nairobiTime.getUTCMinutes())}:${twoDigits(nairobiTime.getUTCSeconds())}`
	);
};

export const parseDateTime = (value: string): number | null => {
	const trimmed = value.trim();
	if (HAS_ZONE.test(trimmed)) {
		const local = trimmed.replace(HAS_ZONE, "").match(SPACED);
		if (!local || !Number.isFinite(nairobiToEpochMs(local))) return null;
		const parsed = Date.parse(trimmed);
		return Number.isNaN(parsed) ? null : parsed;
	}
	const parts = trimmed.match(SPACED) ?? trimmed.match(COMPACT);
	const at = parts && nairobiToEpochMs(parts);
	return Number.isFinite(at) ? at : null;
};

const DOTTED = /^(\d{2})\.(\d{2})\.(\d{4})\s+(\d{2}):(\d{2}):(\d{2})$/;

export const parseDottedDateTime = (value: string): number | null => {
	const parts = value.trim().match(DOTTED);
	if (parts === null) return null;
	const [, day, month, year, hours, minutes, seconds] = parts;
	const compact = `${year}${month}${day}${hours}${minutes}${seconds}`.match(
		COMPACT,
	);
	const at = compact && nairobiToEpochMs(compact);
	return Number.isFinite(at) ? at : null;
};

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function readDarajaBody<T>(
	bytes: Uint8Array,
	parse: (value: JsonValue) => T,
): T {
	const payload: JsonValue = JSON.parse(
		decoder.decode(bytes),
		(key, value, context?: { source?: string }) => {
			if (
				(key === "Value" || key === "amount" || key === "TransAmount") &&
				Number.isFinite(value)
			)
				return context?.source ?? String(value);
			return value;
		},
	);
	return parse(payload);
}
