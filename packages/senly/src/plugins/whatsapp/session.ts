import { realClock } from "@/core/context/clock";

import { WHATSAPP_SESSION_WINDOW_MS } from "./types";

export const isSessionWindowOpen = (
	lastInboundAt: Date | string | null | undefined,
	at: Date = realClock.now(),
): boolean => {
	if (!lastInboundAt) return false;
	const elapsed = at.getTime() - new Date(lastInboundAt).getTime();
	return elapsed >= 0 && elapsed < WHATSAPP_SESSION_WINDOW_MS;
};

// Older payloads without a provider timestamp use receipt time. Never let a
// delayed webhook move the window backwards or a future clock extend it.
export const nextInboundAt = (
	previous: string | null,
	timestamp: string | number | undefined,
	receivedAt: Date,
	consentBoundary?: Date,
): Date | null => {
	if (timestamp !== undefined && !/^[0-9]+$/.test(String(timestamp)))
		return null;
	const ms =
		timestamp === undefined ? receivedAt.getTime() : Number(timestamp) * 1000;
	if (!Number.isSafeInteger(ms) || ms <= 0 || ms > receivedAt.getTime())
		return null;
	if (
		consentBoundary &&
		(timestamp === undefined ||
			ms < Math.floor(consentBoundary.getTime() / 1000) * 1000)
	)
		return null;
	if (previous && Date.parse(previous) >= ms) return null;
	return new Date(ms);
};
