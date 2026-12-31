import { z } from "zod";

const retryHeader = z.string().trim();
export function retryAfterMs(header: unknown) {
	const parsed = retryHeader.safeParse(header);
	if (!parsed.success) return undefined;
	const value = parsed.data;
	if (/^\d+$/.test(value)) {
		const ms = Number(value) * 1000;
		return Number.isSafeInteger(ms) ? ms : undefined;
	}
	const date = new Date(value);
	if (!Number.isFinite(date.getTime()) || date.toUTCString() !== value)
		return undefined;
	return Math.max(0, date.getTime() - Date.now());
}
