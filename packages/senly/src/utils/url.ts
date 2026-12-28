import { SenlyError } from "@senly/errors";
import { trimTrailing } from "@senly/shared";
import { getEnvVar } from "@senly/std-env";

const checkHasPath = (url: string): boolean => {
	try {
		const parsedUrl = new URL(url);
		const pathname = trimTrailing(parsedUrl.pathname, "/") || "/";
		return pathname !== "/";
	} catch {
		throw new SenlyError(
			`Invalid base URL: ${url}. Please provide a valid base URL.`,
		);
	}
};

const assertHasProtocol = (url: string): void => {
	try {
		const parsedUrl = new URL(url);
		if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
			throw new SenlyError(
				`Invalid base URL: ${url}. URL must include 'http://' or 'https://'`,
			);
		}
	} catch (error) {
		if (error instanceof SenlyError) {
			throw error;
		}
		throw new SenlyError(
			`Invalid base URL: ${url}. Please provide a valid base URL.`,
			{ cause: error },
		);
	}
};

const withPath = (url: string, path = "/api/billing") => {
	assertHasProtocol(url);

	const hasPath = checkHasPath(url);
	if (hasPath) {
		return url;
	}

	const trimmedUrl = trimTrailing(url, "/");

	if (!path || path === "/") {
		return trimmedUrl;
	}

	path = path.startsWith("/") ? path : `/${path}`;
	return `${trimmedUrl}${path}`;
};

const validateProxyHeader = (
	header: string,
	type: "host" | "proto",
): boolean => {
	if (!header || header.trim() === "") {
		return false;
	}

	if (type === "proto") {
		return header === "http" || header === "https";
	}

	if (type === "host") {
		const suspiciousPatterns = [
			/\.\./,
			/\0/,
			/[\s]/,
			/^[.]/,
			/[<>'"]/,
			/javascript:/i,
			/file:/i,
			/data:/i,
		];

		if (suspiciousPatterns.some((pattern) => pattern.test(header))) {
			return false;
		}

		const hostnameRegex =
			/^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*(:[0-9]{1,5})?$/;
		const ipv4Regex = /^(\d{1,3}\.){3}\d{1,3}(:[0-9]{1,5})?$/;
		const ipv6Regex = /^\[[0-9a-fA-F:]+\](:[0-9]{1,5})?$/;
		const localhostRegex = /^localhost(:[0-9]{1,5})?$/i;

		return (
			hostnameRegex.test(header) ||
			ipv4Regex.test(header) ||
			ipv6Regex.test(header) ||
			localhostRegex.test(header)
		);
	}

	return false;
};

export const BASE_URL_VARIABLES = [
	"SENLY_URL",
	"NEXT_PUBLIC_SENLY_URL",
	"PUBLIC_SENLY_URL",
	"NUXT_PUBLIC_SENLY_URL",
	"BASE_URL",
] as const;

export const baseURLFromEnvironment = (
	source: Readonly<Record<string, string | undefined>>,
): string | undefined =>
	source.SENLY_URL ||
	source.NEXT_PUBLIC_SENLY_URL ||
	source.PUBLIC_SENLY_URL ||
	source.NUXT_PUBLIC_SENLY_URL ||
	(source.BASE_URL !== "/" ? source.BASE_URL : undefined);

export const getBaseURL = (
	url?: string,
	path?: string,
	request?: Request,
	loadEnv?: boolean,
	trustedProxyHeaders?: boolean | undefined,
) => {
	if (url) {
		return withPath(url, path);
	}

	if (loadEnv !== false) {
		const fromEnv = baseURLFromEnvironment(
			Object.fromEntries(
				BASE_URL_VARIABLES.map((name) => [name, getEnvVar(name)]),
			),
		);
		if (fromEnv) {
			return withPath(fromEnv, path);
		}
	}

	const fromRequest = request?.headers.get("x-forwarded-host");
	const fromRequestProto = request?.headers.get("x-forwarded-proto");
	if (fromRequest && fromRequestProto && trustedProxyHeaders) {
		if (
			validateProxyHeader(fromRequestProto, "proto") &&
			validateProxyHeader(fromRequest, "host")
		) {
			try {
				return withPath(`${fromRequestProto}://${fromRequest}`, path);
			} catch {}
		}
	}

	if (request) {
		const url = getOrigin(request.url);
		if (!url) {
			throw new SenlyError(
				"Could not get origin from request. Please provide a valid base URL.",
			);
		}
		return withPath(url, path);
	}

	if (typeof window !== "undefined" && window.location) {
		return withPath(window.location.origin, path);
	}

	return undefined;
};

export const getOrigin = (url: string) => {
	try {
		const origin = new URL(url).origin;
		return origin === "null" ? null : origin;
	} catch {
		return null;
	}
};

export const getProtocol = (url: string) => {
	try {
		return new URL(url).protocol;
	} catch {
		return null;
	}
};

export const getHost = (url: string) => {
	try {
		return new URL(url).host;
	} catch {
		return null;
	}
};
