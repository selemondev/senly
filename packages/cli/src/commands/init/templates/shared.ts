import { posix } from "node:path";

import { DEFAULT_VERSION } from "@senly/core";

import type { DatabaseId, RedisId } from "../stack";
import type { TemplateContext, TemplateFile } from "./types";

const DATABASE_SETUP: Record<
	DatabaseId,
	{ imports: string[]; value: string; dependencies: string[] }
> = {
	postgres: {
		imports: ['import { Pool } from "pg";'],
		value: "new Pool({ connectionString: process.env.DATABASE_URL })",
		dependencies: ["pg"],
	},
	mysql: {
		imports: ['import { createPool } from "mysql2/promise";'],
		value: [
			"createPool({",
			"    uri: process.env.DATABASE_URL,",
			"    ...(process.env.MYSQL_SERVER_PUBLIC_KEY && {",
			'      serverPublicKey: process.env.MYSQL_SERVER_PUBLIC_KEY.replaceAll("\\\\n", "\\n"),',
			"    }),",
			"  })",
		].join("\n"),
		dependencies: ["mysql2"],
	},
};

interface RedisSetup {
	imports: string[];
	lines: string[];
	dependencies: string[];
}

const redisSetup = (redis: RedisId, bang: string): RedisSetup => {
	if (redis === "upstash") {
		return {
			imports: [
				'import { upstashAdapter } from "@senly/redis/upstash-adapter";',
				'import { Redis } from "@upstash/redis";',
			],
			lines: [
				"  redis: upstashAdapter({",
				"    client: new Redis({",
				`      url: process.env.UPSTASH_REDIS_REST_URL${bang},`,
				`      token: process.env.UPSTASH_REDIS_REST_TOKEN${bang},`,
				"    }),",
				"  }),",
				`  queueConnection: { url: process.env.REDIS_URL${bang} },`,
			],
			dependencies: ["@senly/redis", "@upstash/redis"],
		};
	}
	return {
		imports: [
			'import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";',
			'import { Redis } from "ioredis";',
		],
		lines: [
			"  redis: ioRedisAdapter({",
			`    client: new Redis(process.env.REDIS_URL${bang}, { lazyConnect: true }),`,
			"  }),",
		],
		dependencies: ["@senly/redis", "ioredis"],
	};
};

export type ClientIpSource = "socket" | "x-forwarded-for";

const CLIENT_IP_LINE: Record<ClientIpSource, string> = {
	socket: "  trustSocketAddress: true,",
	"x-forwarded-for": '  trustedIpHeaders: ["x-forwarded-for"],',
};

export const billingFile = (
	ctx: TemplateContext,
	defaultPath: string,
	clientIp: ClientIpSource,
): TemplateFile => {
	const database = DATABASE_SETUP[ctx.database];
	const redis = redisSetup(ctx.redis, ctx.ts ? "!" : "");
	const content = [
		'import { createSenly } from "@senly/core";',
		...(ctx.tunnel
			? ['import { cloudflare } from "@senly/core/plugins";']
			: []),
		...redis.imports,
		...database.imports,
		"",
		"export const billing = createSenly({",
		`  version: ${JSON.stringify(DEFAULT_VERSION)},`,
		`  appName: ${JSON.stringify(ctx.appName)},`,
		`  basePath: ${JSON.stringify(ctx.basePath)},`,
		`  database: ${database.value},`,
		CLIENT_IP_LINE[clientIp],
		...redis.lines,
		'  testClocks: process.env.NODE_ENV === "development",',
		...(ctx.tunnel ? ["  plugins: [cloudflare()],"] : []),
		"});",
		"",
	].join("\n");
	return {
		path: ctx.billing ?? defaultPath,
		content,
		role: "billing",
		dependencies: [...redis.dependencies, ...database.dependencies],
		done: (before) => before.includes("createSenly"),
		manual: content,
	};
};

export const mountFile = (
	path: string,
	content: string,
	dependencies: string[] = [],
): TemplateFile => ({
	path,
	content,
	role: "mount",
	dependencies,
	manual: content,
});

export const importPath = (
	from: string,
	to: string,
	opts: { extension?: boolean } = {},
): string => {
	const target = opts.extension ? to : to.replace(/\.[cm]?[jt]s$/, "");
	const path = posix.relative(posix.dirname(from), target);
	return path.startsWith(".") ? path : `./${path}`;
};

export const routeDir = (basePath: string): string =>
	basePath.split("/").filter(Boolean).join("/");

export const serverRouteDir = (basePath: string): string => {
	const dir = routeDir(basePath);
	if (dir === "api" || dir.startsWith("api/")) {
		return posix.join("server/api", dir.slice(4));
	}
	return posix.join("server/routes", dir);
};

const IMPORT =
	/^import\s[\s\S]*?from\s*["'][^"']+["'];?[ \t]*$|^import\s*["'][^"']+["'];?[ \t]*$/gm;

export const addImports = (source: string, lines: string[]): string | null => {
	const last = [...source.matchAll(IMPORT)].at(-1);
	if (last === undefined) return null;
	const missing = lines.filter((line) => !source.includes(line));
	if (missing.length === 0) return source;
	const end = last.index + last[0].length;
	return `${source.slice(0, end)}\n${missing.join("\n")}${source.slice(end)}`;
};

export const prependToArray = (
	source: string,
	opener: RegExp,
	item: string,
): string | null => {
	const match = opener.exec(source);
	if (match === null) return null;
	const at = match.index + match[0].length;
	const rest = source.slice(at);
	const lineBreak = /^[ \t]*\n([ \t]*)/.exec(rest);
	if (lineBreak !== null) {
		return `${source.slice(0, at)}\n${lineBreak[1]}${item},${rest}`;
	}
	const empty = /^\s*\]/.test(rest);
	return `${source.slice(0, at)}${item}${empty ? "" : ", "}${rest.trimStart()}`;
};

const PLUGINS_IMPORT =
	/import\s*\{([^}]*)\}\s*from\s*(["'])@senly\/core\/plugins\2;?/;
const BILLING_IMPORT =
	/^import[^;]*?from\s*["']@senly\/(?:core|nuxt\/config)["'];?[ \t]*$/m;

const closingBrace = (source: string, open: number): number => {
	let depth = 0;
	let quote: string | null = null;
	for (let i = open; i < source.length; i++) {
		const char = source[i];
		if (quote !== null) {
			if (char === "\\") i++;
			else if (char === quote) quote = null;
		} else if (char === '"' || char === "'" || char === "`") quote = char;
		else if (char === "{") depth++;
		else if (char === "}" && --depth === 0) return i;
	}
	return -1;
};

export const addTunnelPlugin = (source: string): string | null => {
	if (source.includes("cloudflare(")) return source;

	let next: string;
	const plugins = /\bplugins:\s*\[/;
	if (plugins.test(source)) {
		const added = prependToArray(source, plugins, "cloudflare()");
		if (added === null) return null;
		next = added;
	} else {
		const call = /(?:createSenly|defineSenlyConfig)\(\s*\{/.exec(source);
		if (call === null) return null;
		const open = call.index + call[0].length - 1;
		const close = closingBrace(source, open);
		if (close === -1) return null;
		const body = source.slice(open + 1, close);
		const indent = /\n([ \t]+)\S/.exec(body)?.[1] ?? "  ";
		const head = source.slice(0, close).trimEnd();
		const comma = head.endsWith(",") || head.endsWith("{") ? "" : ",";
		const closeIndent = /\n([ \t]*)$/.exec(source.slice(0, close))?.[1] ?? "";
		next = `${head}${comma}\n${indent}plugins: [cloudflare()],\n${closeIndent}${source.slice(close)}`;
	}

	const named = PLUGINS_IMPORT.exec(next);
	if (named !== null) {
		const names = (named[1] ?? "")
			.split(",")
			.map((name) => name.trim())
			.filter(Boolean);
		const quote = named[2] ?? '"';
		return next.replace(
			PLUGINS_IMPORT,
			`import { ${[...names, "cloudflare"].join(", ")} } from ${quote}@senly/core/plugins${quote};`,
		);
	}
	const core = BILLING_IMPORT.exec(next);
	if (core === null) return null;
	const end = core.index + core[0].length;
	return `${next.slice(0, end)}\nimport { cloudflare } from "@senly/core/plugins";${next.slice(end)}`;
};
