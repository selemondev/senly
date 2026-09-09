import { randomBytes } from "node:crypto";

/** The hosted UI origin; the only non-localhost origin the connector serves. */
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

export const createStudioGuard = (
	token: string,
	allowedOrigins: string[],
): StudioGuard => ({
	authorize(request) {
		const presented = request.headers.get("x-studio-token");
		if (presented !== token) {
			return {
				ok: false,
				status: 401,
				reason: "missing or invalid x-studio-token",
			};
		}

		// Origin pinning closes the Drizzle hole: a token leaked into another
		// page's fetches still cannot pass the browser-enforced origin check.
		const origin = request.headers.get("origin");
		if (origin !== null && !allowedOrigins.includes(origin)) {
			return { ok: false, status: 403, reason: `origin ${origin} not allowed` };
		}
		return { ok: true };
	},
});
