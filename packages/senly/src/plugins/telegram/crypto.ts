import {
	createHash,
	createHmac,
	randomBytes,
	timingSafeEqual,
} from "node:crypto";

import * as z from "zod";

import { realClock } from "@/core/context/clock";

const DEFAULT_INIT_DATA_MAX_AGE_SECONDS = 300;
const HEX_SHA256_RE = /^[a-f0-9]{64}$/i;

const initDataUserSchema = z.object({
	id: z.number().int(),
	username: z.string().optional(),
});

export const constantTimeEquals = (a: string, b: string): boolean => {
	const left = Buffer.from(a, "utf8");
	const right = Buffer.from(b, "utf8");
	if (left.length !== right.length) return false;
	return timingSafeEqual(left, right);
};

export const generateLinkToken = (): string =>
	randomBytes(24).toString("base64url");

export const hashLinkToken = (rawToken: string): string =>
	createHash("sha256").update(rawToken, "utf8").digest("hex");

export const verifyTelegramWebhookSecret = (
	headerValue: string | null | undefined,
	expectedSecret: string,
): boolean => {
	if (!headerValue) return false;
	return constantTimeEquals(headerValue, expectedSecret);
};

export const signTelegramInitData = (
	params: Record<string, string>,
	botToken: string,
): string => {
	const entries = Object.entries(params)
		.filter(([key]) => key !== "hash")
		.sort(([a], [b]) => a.localeCompare(b));
	const dataCheckString = entries
		.map(([key, value]) => `${key}=${value}`)
		.join("\n");
	const secretKey = createHmac("sha256", "WebAppData")
		.update(botToken)
		.digest();
	const hash = createHmac("sha256", secretKey)
		.update(dataCheckString)
		.digest("hex");

	const search = new URLSearchParams();
	for (const [key, value] of entries) {
		search.set(key, value);
	}
	search.set("hash", hash);
	return search.toString();
};

export const verifyTelegramInitData = (
	initData: string,
	botToken: string,
	nowDate: Date = realClock.now(),
	maxAgeSeconds: number = DEFAULT_INIT_DATA_MAX_AGE_SECONDS,
): { telegramUserId: string; username: string | null } | null => {
	if (!initData.trim()) return null;

	const params = new URLSearchParams(initData);
	const providedHash = params.get("hash");
	if (!providedHash || !HEX_SHA256_RE.test(providedHash)) return null;

	const entries: [string, string][] = [];
	for (const [key, value] of params.entries()) {
		if (key === "hash") continue;
		entries.push([key, value]);
	}
	entries.sort(([a], [b]) => a.localeCompare(b));
	const dataCheckString = entries
		.map(([key, value]) => `${key}=${value}`)
		.join("\n");

	const secretKey = createHmac("sha256", "WebAppData")
		.update(botToken)
		.digest();
	const expectedHash = createHmac("sha256", secretKey)
		.update(dataCheckString)
		.digest("hex");

	if (!constantTimeEquals(providedHash.toLowerCase(), expectedHash)) {
		return null;
	}

	const authDateRaw = params.get("auth_date");
	if (!authDateRaw) return null;
	const authDate = Number(authDateRaw);
	if (!Number.isInteger(authDate)) return null;

	const nowUnix = Math.floor(nowDate.getTime() / 1000);
	if (nowUnix - authDate > maxAgeSeconds || authDate - nowUnix > 60) {
		return null;
	}

	const rawUser = params.get("user");
	if (!rawUser) return null;

	let parsedJson: unknown;
	try {
		parsedJson = JSON.parse(rawUser);
	} catch {
		return null;
	}

	const parsedUser = initDataUserSchema.safeParse(parsedJson);
	if (!parsedUser.success) return null;

	return {
		telegramUserId: String(parsedUser.data.id),
		username: parsedUser.data.username ?? null,
	};
};
