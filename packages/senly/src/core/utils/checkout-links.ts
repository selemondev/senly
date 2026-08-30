/**
 * Refactor notes:
 * - Collapsed simple checkout token/path/url helpers to single expressions.
 * - Kept checkout link behavior unchanged.
 */
import { randomBytes } from "node:crypto";
import { SenlyError } from "@senly/errors";

const DEFAULT_CHECKOUT_PATH = "/checkout";
const PUBLIC_CHECKOUT_TOKEN_PREFIX = "cs_pub";

export const generatePublicToken = (prefix: string): string => {
	// Bearer capability token for the unauthenticated public checkout page —
	// must be fully random (uuidv7 leaks its creation timestamp in the first
	// 48 bits, leaving only ~74 random bits with a guessable prefix).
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

	const normalizedPath =
		parsedUrl.pathname === "/" ? "" : parsedUrl.pathname.replace(/\/+$/, "");

	return `${parsedUrl.origin}${normalizedPath}`;
};

export const normalizeCheckoutBasePath = (path?: string): string => {
	if (!path) return DEFAULT_CHECKOUT_PATH;

	const trimmedPath = path.trim();
	if (!trimmedPath || trimmedPath === "/") return "/";

	const normalizedPath = trimmedPath
		.replace(/^\/+/, "")
		.replace(/\/+$/, "")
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

export const buildCheckoutSessionUrl = (
	baseUrl: string,
	checkoutPath: string,
): string => `${baseUrl}${checkoutPath}`;

const INVOICE_PAYMENT_PATH_PREFIX = "/pay";

// Hosted invoice-payment page (workstream 3) lives at `/pay/:token`. The token
// is the invoice's `payment_token` capability minted at finalize; this builds
// the customer-facing link that arrears emails point at.
export const buildInvoicePaymentPath = (token: string): string =>
	`${INVOICE_PAYMENT_PATH_PREFIX}/${token}`;

export const buildInvoicePaymentUrl = (
	baseUrl: string,
	token: string,
): string =>
	`${normalizeCheckoutBaseUrl(baseUrl)}${buildInvoicePaymentPath(token)}`;

const BENEFIT_PORTAL_PATH_PREFIX = "/benefits";

// Hosted customer benefit portal lives at `/benefits/:token`. The token is the
// per-customer stateless portal capability (see
// `core/benefits/benefit-portal-token.ts`); this builds the magic link emailed
// to the customer when their benefits are first granted.
export const buildBenefitPortalPath = (token: string): string =>
	`${BENEFIT_PORTAL_PATH_PREFIX}/${token}`;

// The portal PAGE is served at the site ORIGIN (`https://host/benefits/:token`),
// NOT under the API base path. `baseUrl` here is the instance base URL, which
// includes the API mount (e.g. `https://host/api/billing`); we must strip that
// path and use the origin only — otherwise the emailed link would point at
// `/api/billing/benefits/:token`, which is neither the page nor a real API
// route. This mirrors the OAuth callback's return URL (`new URL(baseURL).origin`
// + `/benefits/:token`), so both entry points resolve to the same page.
// `normalizeCheckoutBaseUrl` still validates the URL and throws on a bad one.
export const buildBenefitPortalUrl = (baseUrl: string, token: string): string =>
	`${new URL(normalizeCheckoutBaseUrl(baseUrl)).origin}${buildBenefitPortalPath(token)}`;
