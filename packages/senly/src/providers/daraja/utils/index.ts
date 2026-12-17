import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";

import {
	ApiError,
	MPESA_ERROR_SOURCE,
	paymentErrorDefinitionFor,
} from "@senly/errors";

import { darajaUsesLocalSandbox, envText } from "@/core/providers/catalog";
import {
	C2B_CONFIRMATION_PATH,
	C2B_VALIDATION_PATH,
	PAYMENT_INTENT_CALLBACK_PATH,
} from "@/core/providers/daraja/callback-paths";
import {
	type DarajaCollectSettings,
	darajaSettings,
	requireDarajaSettings,
} from "@/core/providers/daraja/settings";
import {
	isDevelopmentEnvironment,
	providerEnvironment,
} from "@/core/providers/load";

export const DARAJA_CALLBACK_IPS: ReadonlySet<string> = new Set([
	"196.201.214.200",
	"196.201.214.206",
	"196.201.213.114",
	"196.201.214.207",
	"196.201.214.208",
	"196.201.213.44",
	"196.201.212.127",
	"196.201.212.138",
	"196.201.212.129",
	"196.201.212.136",
	"196.201.212.74",
	"196.201.212.69",
]);

export const generatePassword = (
	collect: Pick<DarajaCollectSettings, "businessShortCode" | "passKey">,
	timestamp: string,
): string =>
	Buffer.from(
		`${collect.businessShortCode}${collect.passKey}${timestamp}`,
	).toString("base64");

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

const canonicalMaskedMsisdn = (shown: string) => {
	const compact = shown.replace(/[^0-9*]/g, "");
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
	const shown = canonicalMaskedMsisdn(shownPhone?.trim() ?? "");
	const other = canonicalMaskedMsisdn(otherPhone?.trim() ?? "");
	if (shown.length !== MSISDN_DIGITS || other.length !== MSISDN_DIGITS) {
		return "unknown";
	}
	let matchedSubscriberDigits = 0;
	for (let i = 0; i < MSISDN_DIGITS; i += 1) {
		if (shown[i] === "*" || other[i] === "*") continue;
		if (shown[i] !== other[i]) {
			return "mismatch";
		}
		if (i >= MSISDN_COUNTRY_PREFIX_LENGTH) {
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

const resolveDarajaPathUrl = (
	path: string,
	baseUrl?: string,
	explicitUrl?: string,
) => {
	if (explicitUrl) {
		return explicitUrl;
	}

	const base = baseUrl || providerEnvironment().SENLY_URL;
	if (base) {
		return new URL(path, base.endsWith("/") ? base : `${base}/`).toString();
	}

	throw new Error(
		`Unable to resolve Daraja callback URL for '${path}'. Set baseURL in createSenly, the explicit URL, or SENLY_URL.`,
	);
};

const tunnelCarriesCallbacks = (): boolean => {
	const env = providerEnvironment();
	return isDevelopmentEnvironment(env) && !darajaUsesLocalSandbox(env);
};

export const resolvePublicBaseUrl = (baseUrl?: string, tunnelURL?: string) => {
	if (!tunnelCarriesCallbacks() || !tunnelURL) {
		return baseUrl;
	}

	const basePath = baseUrl ? new URL(baseUrl).pathname : "/";
	return new URL(basePath, tunnelURL).toString();
};

export const resolveCallbackUrl = (baseUrl?: string, tunnelURL?: string) => {
	if (tunnelCarriesCallbacks() && !tunnelURL) {
		throw new Error(
			"Unable to resolve Daraja callback URL: the development tunnel is not connected. Check the tunnel status at GET /tunnel/status.",
		);
	}

	return resolveDarajaPathUrl(
		PAYMENT_INTENT_CALLBACK_PATH,
		resolvePublicBaseUrl(baseUrl, tunnelURL),
	);
};

export const resolveC2BUrls = (
	baseUrl?: string,
	input?: {
		confirmation_url?: string;
		validation_url?: string;
	},
) => {
	return {
		confirmation_url: resolveDarajaPathUrl(
			C2B_CONFIRMATION_PATH,
			baseUrl,
			input?.confirmation_url,
		),
		validation_url: resolveDarajaPathUrl(
			C2B_VALIDATION_PATH,
			baseUrl,
			input?.validation_url,
		),
	};
};

export const resolveTransactionStatusUrls = (
	baseUrl?: string,
	input?: {
		result_url?: string;
		timeout_url?: string;
	},
) => {
	return {
		result_url: resolveDarajaPathUrl(
			PAYMENT_INTENT_CALLBACK_PATH,
			baseUrl,
			input?.result_url,
		),
		timeout_url: resolveDarajaPathUrl(
			PAYMENT_INTENT_CALLBACK_PATH,
			baseUrl,
			input?.timeout_url,
		),
	};
};

export const resolveReversalUrls = (
	baseUrl?: string,
	input?: {
		result_url?: string;
		timeout_url?: string;
	},
) => {
	return {
		result_url: resolveDarajaPathUrl(
			PAYMENT_INTENT_CALLBACK_PATH,
			baseUrl,
			input?.result_url,
		),
		timeout_url: resolveDarajaPathUrl(
			PAYMENT_INTENT_CALLBACK_PATH,
			baseUrl,
			input?.timeout_url,
		),
	};
};

export const normalizeShortCode = (value: string | number) => {
	const shortCode = String(value).trim();

	if (!/^\d{5,9}$/.test(shortCode)) {
		throw new Error(
			"Invalid Daraja short code. Expected a 5-9 digit shortcode.",
		);
	}

	return shortCode;
};

export const configuredDarajaShortCode = (): string =>
	normalizeShortCode(requireDarajaSettings().collect.businessShortCode);

export const darajaPaybillShortCode = (): string | null => {
	const shortCode = envText(
		providerEnvironment(),
		"DARAJA_BUSINESS_SHORT_CODE",
	);
	return shortCode !== undefined && /^\d{5,9}$/.test(shortCode)
		? shortCode
		: null;
};

export const isDarajaPullConfigured = (): boolean =>
	darajaSettings()?.pull !== undefined;

export const isDarajaTransactionStatusConfigured = (): boolean =>
	darajaSettings()?.refund !== undefined;

const MAPPED_DOTTED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;
const MAPPED_HEX = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i;

const unmapIPv4 = (ip: string): string => {
	const dotted = MAPPED_DOTTED.exec(ip);
	if (dotted) return dotted[1]!;
	const hex = MAPPED_HEX.exec(ip);
	if (!hex) return ip;
	const high = Number.parseInt(hex[1]!, 16);
	const low = Number.parseInt(hex[2]!, 16);
	return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
};

export const isAllowedDarajaCallbackIp = (
	ip: string,
	extraIps: readonly string[] = [],
): boolean => {
	const address = unmapIPv4(ip.trim());
	return DARAJA_CALLBACK_IPS.has(address) || extraIps.includes(address);
};
