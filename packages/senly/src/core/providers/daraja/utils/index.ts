/**
 * Refactor notes:
 * - Collapsed a few tiny helpers to shorter equivalents.
 * - Kept Daraja URL and trusted-IP behavior unchanged.
 */
import { Buffer } from "node:buffer";
import { ENV, isDevelopment } from "@senly/std-env";
import type { SenlyOptions } from "@/core/types/init";
import { DarajaProviderError } from "../client";

const DARAJA_CALLBACK_IPS = new Set([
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

export const generateTimestamp = (): string => {
	const now = new Date();
	const year = now.getFullYear();
	const month = String(now.getMonth() + 1).padStart(2, "0");
	const day = String(now.getDate()).padStart(2, "0");
	const hours = String(now.getHours()).padStart(2, "0");
	const minutes = String(now.getMinutes()).padStart(2, "0");
	const seconds = String(now.getSeconds()).padStart(2, "0");
	return `${year}${month}${day}${hours}${minutes}${seconds}`;
};

export const generatePassword = (timestamp: string): string => {
	return Buffer.from(
		`${ENV.DARAJA_BUSINESS_SHORT_CODE}${ENV.DARAJA_PASS_KEY}${timestamp}`,
	).toString("base64");
};

/**
 * Normalize Kenyan phone numbers to 254XXXXXXXXX.
 * Accepts common mobile forms such as 254..., +254..., 07..., 7..., 01..., and 1...
 */
export const normalizePhoneNumber = (phoneNumber: string): string => {
	let normalizedPhoneNumber = phoneNumber
		.replace(/\s+/g, "")
		.replace(/[^0-9+]/g, "");

	if (normalizedPhoneNumber.startsWith("+")) {
		normalizedPhoneNumber = normalizedPhoneNumber.slice(1);
	}

	if (normalizedPhoneNumber.startsWith("0")) {
		normalizedPhoneNumber = `254${normalizedPhoneNumber.slice(1)}`;
	}

	if (
		normalizedPhoneNumber.length === 9 &&
		(normalizedPhoneNumber.startsWith("7") ||
			normalizedPhoneNumber.startsWith("1"))
	) {
		normalizedPhoneNumber = `254${normalizedPhoneNumber}`;
	}

	if (!normalizedPhoneNumber.startsWith("254")) {
		DarajaProviderError("2001");
	}

	if (normalizedPhoneNumber.length !== 12) {
		DarajaProviderError("2001");
	}

	return normalizedPhoneNumber;
};

export const resolveCallbackUrl = (tunnelURL?: string) => {
	const callbackBaseURL = isDevelopment() ? tunnelURL : ENV.SENLY_URL;

	if (!callbackBaseURL) {
		throw new Error(
			"Unable to resolve Daraja callback URL. A callback base URL is required.",
		);
	}

	const normalizedBaseUrl = callbackBaseURL.endsWith("/")
		? callbackBaseURL
		: `${callbackBaseURL}/`;

	return new URL("payment_intents/callback", normalizedBaseUrl).toString();
};

const resolveDarajaPathUrl = (
	path: string,
	baseUrl?: string,
	explicitUrl?: string,
) => {
	if (explicitUrl) {
		return explicitUrl;
	}

	if (baseUrl) {
		const normalizedBaseUrl = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
		return new URL(path, normalizedBaseUrl).toString();
	}

	if (ENV.SENLY_URL) {
		const normalizedBaseUrl = ENV.SENLY_URL.endsWith("/")
			? ENV.SENLY_URL
			: `${ENV.SENLY_URL}/`;
		return new URL(path, normalizedBaseUrl).toString();
	}

	throw new Error(
		`Unable to resolve Daraja callback URL for '${path}'. Set createSenly({ baseURL }), the explicit URL, or SENLY_URL.`,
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
			"providers/daraja/c2b/confirmation",
			baseUrl,
			input?.confirmation_url,
		),
		validation_url: resolveDarajaPathUrl(
			"providers/daraja/c2b/validation",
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
			"providers/daraja/transaction-status/result",
			baseUrl,
			input?.result_url,
		),
		timeout_url: resolveDarajaPathUrl(
			"providers/daraja/transaction-status/timeout",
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
			"payment_intents/callback",
			baseUrl,
			input?.result_url,
		),
		timeout_url: resolveDarajaPathUrl(
			"payment_intents/callback",
			baseUrl,
			input?.timeout_url,
		),
	};
};

export const normalizeShortCode = (value?: string | number) => {
	const shortCode = String(
		value ?? ENV.DARAJA_BUSINESS_SHORT_CODE ?? "",
	).trim();

	if (!/^\d{5,9}$/.test(shortCode)) {
		throw new Error(
			"Invalid Daraja short code. Expected a 5-9 digit shortcode.",
		);
	}

	return shortCode;
};

const DEFAULT_DEVELOPMENT_TRUSTED_IP_HEADERS = ["x-senly-client-ip"] as const;
const DEFAULT_PRODUCTION_TRUSTED_IP_HEADERS: readonly string[] = [];

/**
 * Resolve the callback source IP from the configured trusted headers.
 */
export const getTrustedRequestIp = (
	headers: Headers,
	options?: Pick<SenlyOptions, "trustedIpHeaders">,
): string | null => {
	const trustedIpHeaders = options?.trustedIpHeaders ?? [
		...(isDevelopment()
			? DEFAULT_DEVELOPMENT_TRUSTED_IP_HEADERS
			: DEFAULT_PRODUCTION_TRUSTED_IP_HEADERS),
	];

	for (const headerName of trustedIpHeaders) {
		const normalizedHeaderName = headerName.trim().toLowerCase();

		if (!normalizedHeaderName) {
			continue;
		}

		const headerValue = headers.get(normalizedHeaderName)?.trim();
		if (!headerValue) {
			continue;
		}

		if (normalizedHeaderName === "x-forwarded-for") {
			// Take the RIGHTMOST entry: proxies append the peer address they saw,
			// so the last entry is the one written by our own edge proxy. The
			// leftmost entries are client-supplied and spoofable — trusting them
			// would let anyone forge a Daraja callback source IP.
			const lastIp = headerValue
				.split(",")
				.map((part) => part.trim())
				.filter(Boolean)
				.at(-1);
			if (lastIp) {
				return lastIp;
			}

			continue;
		}

		return headerValue;
	}

	return null;
};

export const isAllowedDarajaCallbackIp = (ip: string): boolean =>
	DARAJA_CALLBACK_IPS.has(ip);
