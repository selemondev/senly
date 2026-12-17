import { randomBytes, timingSafeEqual } from "node:crypto";

export const HOSTED_STUDIO_ORIGIN = "https://studio.senly.dev";

export const generatePairingToken = (): string =>
	randomBytes(32).toString("base64url");

export const DEFAULT_STUDIO_HOST = "127.0.0.1";

export const bareHost = (host: string): string =>
	host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;

export const isWildcardHost = (host: string): boolean =>
	host === "0.0.0.0" || host === "::";

export const isLoopbackHost = (host: string): boolean =>
	host === "localhost" || host === "::1" || host.startsWith("127.");

export const studioUrl = (host: string, port: number): string => {
	if (host === "0.0.0.0") return `http://127.0.0.1:${port}`;
	if (host === "::") return `http://[::1]:${port}`;
	return `http://${host.includes(":") ? `[${host}]` : host}:${port}`;
};

export const studioOriginAllowlist = (
	port: number,
	host: string = DEFAULT_STUDIO_HOST,
): string[] => {
	const origins = [
		HOSTED_STUDIO_ORIGIN,
		`http://127.0.0.1:${port}`,
		`http://localhost:${port}`,
	];
	const own = studioUrl(host, port);
	return origins.includes(own) ? origins : [...origins, own];
};

export type StudioGuardResult =
	| { ok: true }
	| { ok: false; status: number; reason: string };

export type StudioGuardRequest = {
	headers: { get(name: string): string | null };
	url: string;
};

export type StudioGuard = {
	authorize(request: StudioGuardRequest): StudioGuardResult;
};

const utf8 = new TextEncoder();

const tokenMatches = (presented: string | null, token: string): boolean => {
	if (presented === null) return false;
	const offered = utf8.encode(presented);
	const expected = utf8.encode(token);
	return (
		offered.length === expected.length && timingSafeEqual(offered, expected)
	);
};

export const createStudioGuard = (
	token: string,
	allowedOrigins: string[],
	options: { acceptRequestHost?: boolean } = {},
): StudioGuard => ({
	authorize(request) {
		const presented = request.headers.get("x-studio-token");
		if (!tokenMatches(presented, token)) {
			return {
				ok: false,
				status: 401,
				reason: "missing or invalid x-studio-token",
			};
		}

		const origin = request.headers.get("origin");
		if (
			origin !== null &&
			!allowedOrigins.includes(origin) &&
			!(
				options.acceptRequestHost === true &&
				origin === `http://${request.headers.get("host")}`
			)
		) {
			return { ok: false, status: 403, reason: `origin ${origin} not allowed` };
		}
		return { ok: true };
	},
});
