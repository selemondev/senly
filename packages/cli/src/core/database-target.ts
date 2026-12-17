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

const isObjectLike = (value: unknown): value is object =>
	value !== null && Object(value) === value;

const connectionFrom = (fields: ReadonlyMap<string, string>): Connection => ({
	url: fields.get("connectionString") ?? fields.get("uri"),
	host: fields.get("host"),
	port: fields.get("port"),
	database: fields.get("database"),
	user: fields.get("user"),
});

// STRUCTURAL: extracts string/number connection fields from an opaque driver config object into a typed Map.
const readConnectionFields = (target: unknown): Map<string, string> => {
	const fields = new Map<string, string>();
	if (!isObjectLike(target)) return fields;
	for (const [key, value] of Object.entries(target)) {
		const tag = Object.prototype.toString.call(value);
		if (tag === "[object Number]") fields.set(key, String(value));
		else if (tag === "[object String]") {
			const text = String(value);
			if (text !== "") fields.set(key, text);
		}
	}
	return fields;
};

// STRUCTURAL: inspects an opaque driver-specific database option (pg/mysql2 pool or adapter) to extract display metadata.
const connectionOf = (option: unknown): Connection => {
	if (!isObjectLike(option)) return {};
	const topEntries = Object.entries(option);
	const pg = topEntries.find(([k]) => k === "options")?.[1];
	if (isObjectLike(pg)) return connectionFrom(readConnectionFields(pg));
	const pool = topEntries.find(([k]) => k === "pool")?.[1];
	const core = isObjectLike(pool) ? pool : option;
	const config = Object.entries(core).find(([k]) => k === "config")?.[1];
	if (!isObjectLike(config)) return {};
	const mysql = Object.entries(config).find(
		([k]) => k === "connectionConfig",
	)?.[1];
	return connectionFrom(readConnectionFields(mysql));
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

// STRUCTURAL: accepts the opaque database option from a user's billing config to describe the target database.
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
