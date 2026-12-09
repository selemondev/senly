import type { SqlDialect } from "../commands/database";
import type { Row } from "./errors";
import { plain } from "./redact";

export interface DatabaseTarget {
	url: string | null;
	host: string | null;
	name: string | null;
	source: string;
	local: boolean | null;
}

interface Connection {
	url?: string;
	host?: string;
	port?: string;
	database?: string;
	user?: string;
}

const LOCAL_HOSTS = new Set([
	"localhost",
	"127.0.0.1",
	"::1",
	"[::1]",
	"0.0.0.0",
]);
const SECRET_PARAM = /pass|secret|token|key/i;
const URL_VARIABLE = /URL|URI|DSN|CONNECTION/i;

const record = (value: unknown): Record<string, unknown> | null =>
	(typeof value === "object" || typeof value === "function") && value !== null
		? Object.fromEntries(Object.entries(value))
		: null;

const text = (value: unknown): string | undefined => {
	if (typeof value === "number") return String(value);
	return typeof value === "string" && value !== "" ? value : undefined;
};

const connectionFrom = (
	fields: Record<string, unknown> | null,
): Connection => ({
	url: text(fields?.connectionString) ?? text(fields?.uri),
	host: text(fields?.host),
	port: text(fields?.port),
	database: text(fields?.database),
	user: text(fields?.user),
});

const connectionOf = (option: unknown): Connection => {
	const pool = record(option);
	if (pool === null) return {};
	const pg = record(pool.options);
	if (pg !== null) return connectionFrom(pg);
	const core = record(pool.pool) ?? pool;
	const mysql = record(record(core.config)?.connectionConfig);
	return connectionFrom(mysql);
};

const isLocal = (host: string | null): boolean | null => {
	if (host === null) return null;
	if (host === "" || host.startsWith("/")) return true;
	return LOCAL_HOSTS.has(host.toLowerCase()) || host.startsWith("127.");
};

const scrub = (
	raw: string,
): { shown: string; host: string; name: string } | null => {
	try {
		const url = new URL(raw);
		url.password = "";
		for (const key of Array.from(url.searchParams.keys())) {
			if (SECRET_PARAM.test(key)) url.searchParams.delete(key);
		}
		return {
			shown: plain(url.toString()),
			host: url.hostname,
			name: decodeURIComponent(url.pathname.replace(/^\//, "")),
		};
	} catch {
		return null;
	}
};

const sourceOf = (
	raw: string | undefined,
	env: NodeJS.ProcessEnv,
	origins: Record<string, string>,
): string => {
	if (raw === undefined) return "the billing file";
	const keys = Object.keys(env)
		.filter((key) => env[key] === raw && URL_VARIABLE.test(key))
		.toSorted(
			(a, b) => Number(b === "DATABASE_URL") - Number(a === "DATABASE_URL"),
		);
	const key = keys[0];
	if (key === undefined) return "the billing file";
	const file = origins[key];
	return `${key} in ${file ?? "the environment"}`;
};

export const describeTarget = (
	option: unknown,
	dialect: SqlDialect,
	origins: Record<string, string>,
	env: NodeJS.ProcessEnv = process.env,
): DatabaseTarget => {
	const connection = connectionOf(option);
	const source = sourceOf(connection.url, env, origins);
	if (connection.url !== undefined) {
		const parsed = scrub(connection.url);
		if (parsed !== null) {
			return {
				url: parsed.shown,
				host: parsed.host,
				name: parsed.name === "" ? null : parsed.name,
				source,
				local: isLocal(parsed.host),
			};
		}
	}
	if (connection.host !== undefined) {
		const login = connection.user === undefined ? "" : `${connection.user}@`;
		const port = connection.port === undefined ? "" : `:${connection.port}`;
		const name =
			connection.database === undefined ? "" : `/${connection.database}`;
		return {
			url: plain(`${dialect}://${login}${connection.host}${port}${name}`),
			host: connection.host,
			name: connection.database ?? null,
			source,
			local: isLocal(connection.host),
		};
	}
	return {
		url: null,
		host: null,
		name: connection.database ?? null,
		source,
		local: null,
	};
};

export const targetRows = (
	billingFile: string,
	dialect: SqlDialect,
	target: DatabaseTarget,
): Row[] => [
	["Billing file", billingFile],
	["Database", target.url ?? dialect],
	...(target.url === null ? [] : [["Source", target.source] satisfies Row]),
];

export const nonLocalWarning = (
	target: DatabaseTarget,
	effect: string,
): string | null =>
	target.local === false
		? `${target.host} isn't a local database. ${effect} Check ${target.source} if that is not the intended database.`
		: null;
