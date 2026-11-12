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

export const generatePassword = (timestamp: string): string => {
	return Buffer.from(
		`${ENV.DARAJA_BUSINESS_SHORT_CODE}${ENV.DARAJA_PASS_KEY}${timestamp}`,
	).toString("base64");
};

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
		DarajaProviderError("400.002.02");
	}

	if (normalizedPhoneNumber.length !== 12) {
		DarajaProviderError("400.002.02");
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

export const resolvePublicBaseUrl = (baseUrl?: string, tunnelURL?: string) => {
	if (!isDevelopment() || !tunnelURL) {
		return baseUrl;
	}

	const basePath = baseUrl ? new URL(baseUrl).pathname : "/";
	return new URL(basePath, tunnelURL).toString();
};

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

export const isDarajaPullConfigured = (): boolean =>
	Boolean(process.env.DARAJA_PULL_NOMINATED_NUMBER?.trim());

export const isDarajaTransactionStatusConfigured = (): boolean =>
	Boolean(process.env.DARAJA_INITIATOR_NAME?.trim()) &&
	Boolean(
		process.env.DARAJA_SECURITY_CREDENTIAL?.trim() ||
		process.env.DARAJA_INITIATOR_PASSWORD?.trim(),
	);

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

export const isAllowedDarajaCallbackIp = (ip: string): boolean =>
	DARAJA_CALLBACK_IPS.has(unmapIPv4(ip.trim()));
