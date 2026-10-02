import type { Handshake } from "../lib/connector";

/**
 * Non-development always warns, so production is never mistaken for local.
 * Read-only warns everywhere, so every disabled action has its reason on screen.
 */
export const connectionBanner = (
	handshake: Pick<Handshake, "environment" | "readOnly" | "appName">,
): string | null => {
	const place =
		handshake.environment === "production"
			? `Connected to PRODUCTION — ${handshake.appName}`
			: handshake.environment === "test"
				? `Connected to a test environment — ${handshake.appName}`
				: handshake.readOnly
					? `Connected to ${handshake.appName}`
					: null;
	if (place === null) return null;
	return handshake.readOnly
		? `${place} · Read-only: changes are turned off`
		: place;
};
