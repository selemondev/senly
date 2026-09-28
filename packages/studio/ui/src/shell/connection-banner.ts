import type { Handshake } from "../lib/connector";

/**
 * The shell's banner text, or null when there is nothing to warn about.
 * Non-development environments always get one, since editing production
 * believing it is local is the mistake it exists to stop. A read-only
 * connector gets one in any environment, so every disabled action has its
 * reason on screen, not only in its accessible name.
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
