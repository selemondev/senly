import * as z from "zod";

export const TELEMETRY_SCHEMA_VERSION = 1;
export const MAX_EVENTS_PER_BATCH = 20;
export const MAX_BODY_BYTES = 16_384;

// Free-text fields are constrained to short identifiers, so an email, URL, path or message cannot fit.
const slug = z.string().regex(/^[a-z0-9-]{1,40}$/);
const slugList = (max: number) => z.array(slug).max(max);
const version = z.string().regex(/^[0-9A-Za-z.+-]{1,40}$/);
const uuidV4 = z.uuidv4();
const database = z.enum(["postgres", "mysql"]).nullable();

export const telemetryEnvironmentSchema = z.strictObject({
	os: z.enum(["linux", "darwin", "win32", "other"]),
	arch: z.string().regex(/^[a-z0-9_]{1,20}$/),
	runtime: z.enum(["node", "bun", "deno", "workerd", "other"]),
	runtimeVersion: version,
	ci: z.boolean(),
	nodeEnv: z.enum(["development", "production", "test", "other"]),
});

export const cliCommandPropertiesSchema = z.strictObject({
	command: slug,
	subcommand: slug.nullable(),
	flags: slugList(30),
	framework: slug.nullable(),
	database,
	redis: z.enum(["ioredis", "upstash"]).nullable(),
	packageManager: z.enum(["npm", "pnpm", "yarn", "bun"]).nullable(),
	agents: slugList(20),
	outcome: z.enum(["success", "failure", "cancelled"]),
	errorCode: z
		.string()
		.regex(/^[A-Z0-9_]{1,64}$/)
		.nullable(),
	durationMs: z.int().min(0).max(86_400_000),
});

export const coreBootPropertiesSchema = z.strictObject({
	database,
	databaseDriver: z.enum(["pg", "mysql2", "kysely", "drizzle", "other"]),
	redis: z.enum(["ioredis", "upstash", "other"]),
	apiVersion: version,
	providers: slugList(20),
	plugins: slugList(50),
	features: z.strictObject({
		testClocks: z.boolean(),
		email: slug.nullable(),
		storage: z.boolean(),
		trustedOrigins: z.boolean(),
		rateLimitDisabled: z.boolean(),
		queueConnection: z.boolean(),
	}),
});

export const studioLaunchPropertiesSchema = z.strictObject({
	readOnly: z.boolean(),
	devUi: z.boolean(),
	database,
	sqlAccess: z.boolean(),
});

export const telemetryPropertiesSchemas = {
	"cli.command": cliCommandPropertiesSchema,
	"core.boot": coreBootPropertiesSchema,
	"studio.launch": studioLaunchPropertiesSchema,
} as const;

export const telemetryPackageNameSchema = z.enum([
	"@senly/cli",
	"@senly/core",
	"@senly/studio",
]);

const eventBase = {
	schemaVersion: z.literal(TELEMETRY_SCHEMA_VERSION),
	anonymousId: uuidV4,
	projectId: z
		.string()
		.regex(/^[a-f0-9]{64}$/)
		.nullable(),
	sessionId: uuidV4,
	timestamp: z.iso.datetime(),
	packageName: telemetryPackageNameSchema,
	senlyVersion: version,
	environment: telemetryEnvironmentSchema,
};

export const telemetryEventSchema = z.discriminatedUnion("event", [
	z.strictObject({
		...eventBase,
		event: z.literal("cli.command"),
		properties: cliCommandPropertiesSchema,
	}),
	z.strictObject({
		...eventBase,
		event: z.literal("core.boot"),
		properties: coreBootPropertiesSchema,
	}),
	z.strictObject({
		...eventBase,
		event: z.literal("studio.launch"),
		properties: studioLaunchPropertiesSchema,
	}),
]);

export const telemetryBatchSchema = z.strictObject({
	events: z.array(telemetryEventSchema).min(1).max(MAX_EVENTS_PER_BATCH),
});

export type TelemetryEnvironment = z.infer<typeof telemetryEnvironmentSchema>;
export type CliCommandProperties = z.infer<typeof cliCommandPropertiesSchema>;
export type CoreBootProperties = z.infer<typeof coreBootPropertiesSchema>;
export type StudioLaunchProperties = z.infer<
	typeof studioLaunchPropertiesSchema
>;
export type TelemetryPackageName = z.infer<typeof telemetryPackageNameSchema>;
export type TelemetryEvent = z.infer<typeof telemetryEventSchema>;
export type TelemetryEventName = TelemetryEvent["event"];
export type TelemetryBatch = z.infer<typeof telemetryBatchSchema>;
export type TelemetryPropertiesFor<E extends TelemetryEventName> = z.infer<
	(typeof telemetryPropertiesSchemas)[E]
>;
