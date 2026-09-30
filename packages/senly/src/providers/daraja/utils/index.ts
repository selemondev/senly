import { Buffer } from "node:buffer";

import { ENV, isDevelopment } from "@senly/std-env";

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

/**
 * Base URL Safaricom can reach. In development the tunnel forwards to the local
 * server's origin, so the base path is carried onto the tunnel origin; without a
 * tunnel the baseURL is returned as-is.
 */
export const resolvePublicBaseUrl = (baseUrl?: string, tunnelURL?: string) => {
	if (!isDevelopment() || !tunnelURL) {
		return baseUrl;
	}

	const basePath = baseUrl ? new URL(baseUrl).pathname : "/";
	return new URL(basePath, tunnelURL).toString();
};

/** STK Push CallBackURL under the instance base path. */
export const resolveCallbackUrl = (baseUrl?: string, tunnelURL?: string) => {
	if (isDevelopment() && !tunnelURL) {
		throw new Error(
			"Unable to resolve Daraja callback URL. A callback base URL is required.",
		);
	}

	return resolveDarajaPathUrl(
		"payment_intents/callback",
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

/**
 * Transaction-status results and timeouts go to the shared Daraja callback
 * route, whose handler processes both body shapes; there is no dedicated route.
 */
export const resolveTransactionStatusUrls = (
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

export const isAllowedDarajaCallbackIp = (ip: string): boolean =>
	DARAJA_CALLBACK_IPS.has(ip);
