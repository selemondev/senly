import { getEnvVar, isDevelopment, isStudioRun } from "@senly/std-env";
import {
	type CoreBootProperties,
	createTelemetry,
	type TelemetryClient,
	type TelemetryClientOptions,
} from "@senly/telemetry";
import * as z from "zod";

import { version } from "../../package.json" with { type: "json" };
import type { ProviderRegistry } from "../payments/provider-registry";
import type { RuntimeDatabaseDialect, SenlyOptions } from "../types/init";

type BootContext = {
	adapter: { id: string; options?: unknown };
	version: string;
	paymentRegistry: ProviderRegistry;
	logger: { info(message: string): void };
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
	"inbound",
	"mailersend",
	"nodemailer",
	"postmark",
	"resend",
	"sendgrid",
]);

declare global {
	var __senlyCoreBootSent: true | undefined;
}

const adapterProviderSchema = z.object({ provider: z.string() });
const databaseTypeSchema = z.object({ type: z.enum(["postgres", "mysql"]) });
const ioRedisStatusSchema = z.object({ status: z.string() });

type BootDatabaseInput = SenlyOptions["database"] | { getConnection(): void };

const kyselyDialect = (
	dialect: RuntimeDatabaseDialect,
): CoreBootProperties["database"] => {
	if (
		!("createAdapter" in dialect) ||
		!(dialect.createAdapter instanceof Function)
	) {
		return null;
	}
	const created: unknown = dialect.createAdapter.call(dialect);
	if (!(created instanceof Object)) return null;
	const adapterName =
		created.constructor instanceof Function
			? created.constructor.name
			: undefined;
	if (adapterName === "PostgresAdapter") return "postgres";
	if (adapterName === "MysqlAdapter") return "mysql";
	return null;
};

const describeDatabase = (
	database: BootDatabaseInput,
	adapter: BootContext["adapter"],
): Pick<CoreBootProperties, "database" | "databaseDriver"> => {
	if (database instanceof Function) {
		const parsed = adapterProviderSchema.safeParse(adapter.options);
		const provider = parsed.success ? parsed.data.provider : undefined;
		return {
			database:
				provider === "pg" ? "postgres" : provider === "mysql" ? "mysql" : null,
			databaseDriver:
				adapter.id === "drizzle" || adapter.id === "kysely"
					? adapter.id
					: "other",
		};
	}
	if (database instanceof Object) {
		if ("db" in database) {
			const parsed = databaseTypeSchema.safeParse(database);
			return {
				database: parsed.success ? parsed.data.type : null,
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

const redisKind = (raw: unknown): CoreBootProperties["redis"] => {
	if (
		ioRedisStatusSchema.safeParse(raw).success &&
		raw instanceof Object &&
		"duplicate" in raw &&
		raw.duplicate instanceof Function
	) {
		return "ioredis";
	}
	if (
		raw instanceof Object &&
		"client" in raw &&
		raw.client instanceof Object &&
		"request" in raw.client &&
		raw.client.request instanceof Function
	) {
		return "upstash";
	}
	return "other";
};

const emailProvider = (email: SenlyOptions["email"]): string | null => {
	if (email === undefined) return null;
	return email.provider !== undefined && EMAIL_PROVIDERS.has(email.provider)
		? email.provider
		: "custom";
};

export const coreBootProperties = (
	options: SenlyOptions,
	context: BootContext,
): CoreBootProperties => ({
	...describeDatabase(options.database, context.adapter),
	redis: redisKind(options.redis.getRawClient()),
	apiVersion: context.version,
	providers: context.paymentRegistry
		.ids()
		.map((id) => id.toLowerCase())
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
		getEnvVar("SENLY_INTROSPECT") === "1" ||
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
			notice: (notice) => context.logger.info(notice),
		});
		client.record("core.boot", properties);
		await client.flush();
	} catch {}
};
