import { randomBytes } from "node:crypto";

import { SenlyError } from "@senly/errors";
import { trimTrailing } from "@senly/shared";

const DEFAULT_CHECKOUT_PATH = "/checkout";
const PUBLIC_CHECKOUT_TOKEN_PREFIX = "cs_pub";

export const generatePublicToken = (prefix: string): string => {
	// Fully random because a uuidv7 bearer token would leak its timestamp and leave only ~74 random bits.
	return `${prefix}_${randomBytes(24).toString("base64url")}`;
};

export const normalizeCheckoutBaseUrl = (baseUrl: string): string => {
	let parsedUrl: URL;

	try {
		parsedUrl = new URL(baseUrl);
	} catch (error) {
		throw new SenlyError(
			`Invalid checkout base URL: ${baseUrl}. Please provide a valid URL.`,
			{ cause: error },
		);
	}

	if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
		throw new SenlyError(
			`Invalid checkout base URL: ${baseUrl}. URL must include 'http://' or 'https://'`,
		);
	}

	parsedUrl.search = "";
	parsedUrl.hash = "";

	const normalizedPath = trimTrailing(parsedUrl.pathname, "/");

	return `${parsedUrl.origin}${normalizedPath}`;
};

export const normalizeCheckoutBasePath = (path?: string): string => {
	if (!path) return DEFAULT_CHECKOUT_PATH;

	const trimmedPath = path.trim();
	if (!trimmedPath || trimmedPath === "/") return "/";

	const normalizedPath = trimTrailing(trimmedPath, "/")
		.replace(/^\/+/, "")
		.replace(/\/{2,}/g, "/");

	return `/${normalizedPath}`;
};

export const generateCheckoutSessionPublicToken = (): string =>
	generatePublicToken(PUBLIC_CHECKOUT_TOKEN_PREFIX);

export const buildCheckoutSessionPath = (
	basePath: string,
	publicToken: string,
): string =>
	basePath === "/" ? `/${publicToken}` : `${basePath}/${publicToken}`;

/** Joins the normalized base URL and checkout path: `https://shop.example.co.ke` + `/checkout/cs_pub_…`. */
export const buildCheckoutSessionUrl = (
	baseUrl: string,
	checkoutPath: string,
): string => `${baseUrl}${checkoutPath}`;

const INVOICE_PAYMENT_PATH_PREFIX = "/pay";

export const buildInvoicePaymentPath = (token: string): string =>
	`${INVOICE_PAYMENT_PATH_PREFIX}/${token}`;

export const buildInvoicePaymentUrl = (
	baseUrl: string,
	token: string,
): string =>
	`${normalizeCheckoutBaseUrl(baseUrl)}${buildInvoicePaymentPath(token)}`;

export const buildInvoiceEmailPaymentUrl = (
	baseUrl: string,
	token: string,
	subscriptionId: string | null,
): string =>
	buildInvoicePaymentUrl(
		subscriptionId ? new URL(baseUrl).origin : baseUrl,
		token,
	);

const BENEFIT_PORTAL_PATH_PREFIX = "/benefits";

export const buildBenefitPortalPath = (token: string): string =>
	`${BENEFIT_PORTAL_PATH_PREFIX}/${token}`;

export const buildBenefitPortalUrl = (baseUrl: string, token: string): string =>
	`${new URL(normalizeCheckoutBaseUrl(baseUrl)).origin}${buildBenefitPortalPath(token)}`;
