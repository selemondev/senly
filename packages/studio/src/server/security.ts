import { randomBytes, timingSafeEqual } from "node:crypto";

export const HOSTED_STUDIO_ORIGIN = "https://studio.senly.app";

export const generatePairingToken = (): string =>
	randomBytes(32).toString("base64url");

export const studioOriginAllowlist = (port: number): string[] => [
	HOSTED_STUDIO_ORIGIN,
	`http://127.0.0.1:${port}`,
	`http://localhost:${port}`,
];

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
		if (origin !== null && !allowedOrigins.includes(origin)) {
			return { ok: false, status: 403, reason: `origin ${origin} not allowed` };
		}
		return { ok: true };
	},
});
