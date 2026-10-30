import { isDevelopment, isStudioRun } from "@senly/std-env";
import {
	type CoreBootProperties,
	createTelemetry,
	type TelemetryClient,
	type TelemetryClientOptions,
} from "@senly/telemetry";

import { version } from "../../package.json" with { type: "json" };
import { paymentRegistry } from "../payments/registry";
import type { SenlyOptions } from "../types/init";

type BootContext = {
	adapter: { id: string; options?: unknown };
	version: string;
};

const SLUG = /^[a-z0-9-]{1,40}$/;
const BUILTIN_PLUGINS = new Set([
	"better-auth",
	"github",
	"discord",
	"slack",
	"tunnel",
]);
const EMAIL_PROVIDERS = new Set([
	"aws-ses",
	"mailersend",
	"nodemailer",
	"postmark",
	"resend",
	"sendgrid",
]);

declare global {
	// On globalThis rather than in module scope so a `bun --hot` reload, which re-runs this module, still sends once.
	var __senlyCoreBootSent: true | undefined;
}

const hasKey = <K extends string>(
	value: unknown,
	key: K,
): value is Record<K, unknown> =>
	typeof value === "object" && value !== null && key in value;

const property = <K extends string>(value: unknown, key: K): unknown =>
	hasKey(value, key) ? value[key] : undefined;

// Kysely names its adapters PostgresAdapter and MysqlAdapter; third-party dialects (Neon, PGlite) reuse them.
const kyselyDialect = (dialect: unknown): CoreBootProperties["database"] => {
	const createAdapter = property(dialect, "createAdapter");
	if (typeof createAdapter !== "function") return null;
	const name = property(createAdapter.call(dialect), "constructor");
	const adapterName = typeof name === "function" ? name.name : undefined;
	if (adapterName === "PostgresAdapter") return "postgres";
	if (adapterName === "MysqlAdapter") return "mysql";
	return null;
};

// Same order as getAdapter, which decides how each database form is opened.
const describeDatabase = (
	database: unknown,
	adapter: BootContext["adapter"],
): Pick<CoreBootProperties, "database" | "databaseDriver"> => {
	if (typeof database === "function") {
		const provider = property(adapter.options, "provider");
		return {
			database:
				provider === "pg" ? "postgres" : provider === "mysql" ? "mysql" : null,
			databaseDriver:
				adapter.id === "drizzle" || adapter.id === "kysely"
					? adapter.id
					: "other",
		};
	}
	if (typeof database === "object" && database !== null) {
		if ("db" in database) {
			const type = property(database, "type");
			return {
				database: type === "postgres" || type === "mysql" ? type : null,
				databaseDriver: "kysely",
			};
		}
		if ("dialect" in database)
			return {
				database: kyselyDialect(database.dialect),
				databaseDriver: "kysely",
			};
		if ("createDriver" in database)
			return { database: kyselyDialect(database), databaseDriver: "kysely" };
		if ("connect" in database)
			return { database: "postgres", databaseDriver: "pg" };
		if ("getConnection" in database)
			return { database: "mysql", databaseDriver: "mysql2" };
	}
	return { database: null, databaseDriver: "other" };
};

// The adapters wrap the client without naming it, so the raw client's shape tells them apart.
const redisKind = (raw: unknown): CoreBootProperties["redis"] => {
	if (
		typeof property(raw, "status") === "string" &&
		typeof property(raw, "duplicate") === "function"
	)
		return "ioredis";
	if (typeof property(property(raw, "client"), "request") === "function")
		return "upstash";
	return "other";
};

const emailProvider = (email: unknown): string | null => {
	if (email === undefined) return null;
	const provider = property(email, "provider");
	return typeof provider === "string" && EMAIL_PROVIDERS.has(provider)
		? provider
		: "custom";
};

/** The `core.boot` properties: option shapes and built-in ids only, never values the app configured. */
export const coreBootProperties = (
	options: SenlyOptions,
	context: BootContext,
): CoreBootProperties => ({
	...describeDatabase(options.database, context.adapter),
	redis: redisKind(options.redis.getRawClient()),
	apiVersion: context.version,
	providers: paymentRegistry
		.list()
		.map((provider) => String(provider.id).toLowerCase())
		.filter((id) => SLUG.test(id)),
	plugins: (options.plugins ?? []).map((plugin) =>
		BUILTIN_PLUGINS.has(plugin.id) ? plugin.id : "custom",
	),
	features: {
		testClocks: options.testClocks === true,
		email: emailProvider(options.email),
		storage: options.storage !== undefined,
		trustedOrigins: (options.trustedOrigins?.length ?? 0) > 0,
		rateLimitDisabled: options.rateLimit?.enabled === false,
		queueConnection: options.queueConnection !== undefined,
	},
});

/**
 * Records and sends `core.boot` once per process, only when NODE_ENV is development and never for schema introspection
 * or Studio runs. Callers must not await it on the startup path; it never rejects.
 */
export const recordCoreBoot = async (
	options: SenlyOptions,
	context: BootContext,
	create: (
		clientOptions: TelemetryClientOptions,
	) => Promise<TelemetryClient> = createTelemetry,
): Promise<void> => {
	if (
		globalThis.__senlyCoreBootSent ||
		!isDevelopment() ||
		process.env.SENLY_INTROSPECT === "1" ||
		isStudioRun()
	)
		return;
	globalThis.__senlyCoreBootSent = true;
	try {
		const properties = coreBootProperties(options, context);
		const client = await create({
			packageName: "@senly/core",
			senlyVersion: version,
			...options.telemetry,
		});
		client.record("core.boot", properties);
		await client.flush();
	} catch {
		// Telemetry never affects the app.
	}
};
