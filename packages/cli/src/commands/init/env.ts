import { randomBytes } from "node:crypto";

import { parseEnv } from "../../core/project";
import type { DatabaseId, RedisId } from "./stack";

export interface EnvKey {
	key: string;
	value: string;
}

export interface EnvAnswers {
	databaseUrl?: string;
	consumerKey?: string;
	consumerSecret?: string;
}

// The payment provider's public sandbox till and its pass key, the same for every sandbox app.
const SANDBOX_SHORT_CODE = "174379";
const SANDBOX_PASS_KEY =
	"bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919";

export const TUNNEL_KEYS = [
	"SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID",
	"SENLY_TUNNEL_CLOUDFLARE_TOKEN",
	"SENLY_TUNNEL_CLOUDFLARE_HOSTNAME",
];

/** A local connection string to show as the example for each database. */
export const databaseUrlPlaceholder = (database: DatabaseId): string =>
	database === "mysql"
		? "mysql://root@localhost:3306/app"
		: "postgres://localhost:5432/app";

// Upstash hands out its own URLs, so there is no local default to write.
const redisKeys = (redis: RedisId): EnvKey[] =>
	redis === "upstash"
		? [
				{ key: "UPSTASH_REDIS_REST_URL", value: "" },
				{ key: "UPSTASH_REDIS_REST_TOKEN", value: "" },
				{ key: "REDIS_URL", value: "" },
			]
		: [{ key: "REDIS_URL", value: "redis://localhost:6379" }];

/** Every key the billing file reads, with the value init writes when it's missing. */
export const envKeys = (input: {
	answers: EnvAnswers;
	tunnel: boolean;
	database: DatabaseId;
	redis: RedisId;
	/** Where the dev server runs, so doctor and listen can find the app; null when the app already names its URL. */
	appUrl: string | null;
}): EnvKey[] => [
	{ key: "DATABASE_URL", value: input.answers.databaseUrl ?? "" },
	...redisKeys(input.redis),
	{ key: "SENLY_WEBHOOK_SECRET", value: randomBytes(32).toString("hex") },
	...(input.appUrl === null ? [] : [{ key: "SENLY_URL", value: input.appUrl }]),
	{ key: "DARAJA_CONSUMER_KEY", value: input.answers.consumerKey ?? "" },
	{ key: "DARAJA_CONSUMER_SECRET", value: input.answers.consumerSecret ?? "" },
	{ key: "DARAJA_BUSINESS_SHORT_CODE", value: SANDBOX_SHORT_CODE },
	{ key: "DARAJA_PASS_KEY", value: SANDBOX_PASS_KEY },
	...(input.tunnel ? TUNNEL_KEYS.map((key) => ({ key, value: "" })) : []),
];

// dotenv has no escapes inside quotes, so a value with a double quote goes in single quotes.
const format = ({ key, value }: EnvKey): string => {
	if (!/[\s#"'`]/.test(value)) return `${key}=${value}`;
	return value.includes('"') ? `${key}='${value}'` : `${key}="${value}"`;
};

/**
 * Appends the keys that aren't set yet, in `existing` (every env file init reads) or in `before`; values already there
 * are never touched. `empty` lists every key in `keys` that still has no value, added now or already there.
 */
export interface EnvAppend {
	content: string;
	added: string[];
	empty: string[];
}

const HEADER = "# Senly";

export const appendEnv = (
	before: string | null,
	keys: EnvKey[],
	existing: Record<string, string>,
): EnvAppend => {
	const content = before ?? "";
	const values = { ...parseEnv(content), ...existing };
	const missing = keys.filter(({ key }) => !Object.hasOwn(values, key));
	const empty = keys.flatMap(({ key, value }) =>
		(values[key] ?? value) === "" ? [key] : [],
	);
	if (missing.length === 0) return { content, added: [], empty };

	// A file init already added keys to keeps one header; the new keys follow it at the end.
	const header = content.split(/\r?\n/).includes(HEADER) ? "" : `${HEADER}\n`;
	const lead =
		content === "" || (header === "" && content.endsWith("\n"))
			? ""
			: content.endsWith("\n") || header === ""
				? "\n"
				: "\n\n";
	return {
		content: `${content}${lead}${header}${missing.map(format).join("\n")}\n`,
		added: missing.map(({ key }) => key),
		empty,
	};
};

/** The env file with every value replaced by `•••`, for previews that may end up in logs. Empty values stay empty. */
export const maskEnv = (text: string): string =>
	text.replace(
		/^([ \t]*(?:export[ \t]+)?[\w.-]+[ \t]*=)[ \t]*\S.*$/gm,
		"$1•••",
	);
