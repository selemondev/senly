import { formatCountdown } from "./stablecoin-checkout";

/** The approval window left on a phone prompt: a countdown, or `confirming` once the window has run out. */
export type CheckoutPromptWait =
	| { kind: "counting"; time: string }
	| { kind: "confirming" };

/** Milliseconds the server clock runs ahead of the browser clock, from the `serverTime` of a view received at `receivedAt`. */
export function checkoutClockOffset(
	serverTime: string | null,
	receivedAt: number,
): number {
	const server = Date.parse(serverTime ?? "");
	return Number.isNaN(server) ? 0 : server - receivedAt;
}

/** The approval window left at `now` on a prompt that the server stops waiting for at `expiresAt`; null when `expiresAt` is not a date. */
export function checkoutPromptWait(window: {
	expiresAt: string;
	clockOffsetMs: number;
	now: number;
}): CheckoutPromptWait | null {
	const expires = Date.parse(window.expiresAt);
	if (Number.isNaN(expires)) return null;
	const left = expires - (window.now + window.clockOffsetMs);
	return left > 0
		? { kind: "counting", time: formatCountdown(left) }
		: { kind: "confirming" };
}
