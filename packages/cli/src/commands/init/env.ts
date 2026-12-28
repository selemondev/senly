import { randomBytes } from "node:crypto";

import {
	PROVIDER_ENVIRONMENT,
	type ProviderEnvironment,
} from "@senly/provider/catalog";

import { parseEnv, parseEnvLines } from "../../core/project";
import type { DatabaseId, RedisId } from "./stack";

export interface EnvKey {
	key: string;
	value: string;
}

export interface EnvBlock {
	title: string;
	keys: EnvKey[];
}

export interface EnvAnswers {
	databaseUrl?: string;
}

export const TUNNEL_KEYS = [
	"SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID",
	"SENLY_TUNNEL_CLOUDFLARE_TOKEN",
	"SENLY_TUNNEL_CLOUDFLARE_HOSTNAME",
];

export const databaseUrlPlaceholder = (database: DatabaseId): string =>
	database === "mysql"
		? "mysql://root@localhost:3306/app"
		: "postgres://localhost:5432/app";

const redisKeys = (redis: RedisId): EnvKey[] =>
	redis === "upstash"
		? [
				{ key: "UPSTASH_REDIS_REST_URL", value: "" },
				{ key: "UPSTASH_REDIS_REST_TOKEN", value: "" },
				{ key: "REDIS_URL", value: "" },
			]
		: [{ key: "REDIS_URL", value: "redis://localhost:6379" }];

export const envKeys = (input: {
	answers: EnvAnswers;
	tunnel: boolean;
	database: DatabaseId;
	redis: RedisId;
	appUrl: string | null;
}): EnvKey[] => [
	{ key: "DATABASE_URL", value: input.answers.databaseUrl ?? "" },
	...redisKeys(input.redis),
	{ key: "SENLY_SECRET", value: randomBytes(32).toString("hex") },
	...(input.appUrl === null ? [] : [{ key: "SENLY_URL", value: input.appUrl }]),
	...(input.tunnel ? TUNNEL_KEYS.map((key) => ({ key, value: "" })) : []),
];

export const providerBlocks = (
	providers: readonly ProviderEnvironment[] = PROVIDER_ENVIRONMENT,
): EnvBlock[] =>
	providers.flatMap(({ name, template, variables }) => {
		const keys =
			template?.map((entry) => ({ ...entry })) ??
			variables.map(({ name }) => ({ key: name, value: "" }));
		return keys.length ? [{ title: name, keys }] : [];
	});

export const namesOnly = (keys: readonly EnvKey[]): EnvKey[] =>
	keys.map(({ key }) => ({ key, value: "" }));

const format = ({ key, value }: EnvKey): string => {
	if (!/[\s#"'`]/.test(value)) return `${key}=${value}`;
	return value.includes('"') ? `${key}='${value}'` : `${key}="${value}"`;
};

export const fillDatabaseUrl = (content: string, value: string): string => {
	const matches = parseEnvLines(content).filter(
		(entry) => entry.key === "DATABASE_URL",
	);
	if (
		matches.length !== 1 ||
		matches[0]?.value !== "" ||
		!value ||
		/[\r\n]/.test(value)
	)
		return content;
	return content.replace(/^DATABASE_URL=[ \t]*$/m, () =>
		format({ key: "DATABASE_URL", value }),
	);
};

export interface EnvAppend {
	content: string;
	added: string[];
	empty: string[];
}

const HEADER = "# Senly";

const mentions = (content: string, name: string): boolean =>
	new RegExp(`^[ \\t]*#?[ \\t]*(?:export[ \\t]+)?${name}[ \\t]*=`, "m").test(
		content,
	);

export const appendEnv = (
	before: string | null,
	keys: EnvKey[],
	existing: Record<string, string>,
	blocks: readonly EnvBlock[] = [],
): EnvAppend => {
	const content = before ?? "";
	const values = { ...parseEnv(content), ...existing };
	const missing = keys.filter(({ key }) => !Object.hasOwn(values, key));
	const empty = keys.flatMap(({ key, value }) =>
		(values[key] ?? value) === "" ? [key] : [],
	);
	const unwritten = blocks.filter(
		(block) =>
			block.keys.length > 0 &&
			block.keys.every(
				({ key }) => !Object.hasOwn(values, key) && !mentions(content, key),
			),
	);

	let after = content;
	if (missing.length > 0) {
		const header = content.split(/\r?\n/).includes(HEADER) ? "" : `${HEADER}\n`;
		const lead =
			content === "" || (header === "" && content.endsWith("\n"))
				? ""
				: content.endsWith("\n") || header === ""
					? "\n"
					: "\n\n";
		after = `${content}${lead}${header}${missing.map(format).join("\n")}\n`;
	}
	for (const block of unwritten) {
		const lines = block.keys.map((key) => `# ${format(key)}`).join("\n");
		const lead = after === "" ? "" : after.endsWith("\n") ? "\n" : "\n\n";
		after = `${after}${lead}# ${block.title}\n${lines}\n`;
	}
	return { content: after, added: missing.map(({ key }) => key), empty };
};

export const maskEnv = (text: string): string =>
	text.replace(
		/^([ \t]*(?:export[ \t]+)?[\w.-]+[ \t]*=)[ \t]*\S.*$/gm,
		"$1•••",
	);
