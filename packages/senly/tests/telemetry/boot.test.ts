import { awsSesAdapter } from "@senly/email/aws-ses-adapter";
import { inboundAdapter } from "@senly/email/inbound-adapter";
import { mailerSendAdapter } from "@senly/email/mailersend-adapter";
import { nodemailerAdapter } from "@senly/email/nodemailer-adapter";
import { postmarkAdapter } from "@senly/email/postmark-adapter";
import { resendAdapter } from "@senly/email/resend-adapter";
import { sendgridAdapter } from "@senly/email/sendgrid-adapter";
import type { TelemetryClient, TelemetryClientOptions } from "@senly/telemetry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineSenlyPlugin } from "@/core/plugins/types";
import type * as Boot from "@/core/telemetry/boot";
import type { SenlyOptions } from "@/core/types/init";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

const ioredisRaw = {
	status: "ready",
	duplicate: () => ({}),
	options: { host: "localhost", port: 6379 },
};
const upstashRaw = {
	client: { request: async () => ({}) },
	pipeline: () => ({}),
};
type RawRedisStub =
	| typeof ioredisRaw
	| typeof upstashRaw
	| Record<string, never>;

const redisOver = (raw: RawRedisStub) =>
	partialFake<SenlyOptions["redis"]>({ getRawClient: () => raw });

const pgPool = { connect: () => ({}), totalCount: 0 };

const options = (overrides: Partial<SenlyOptions> = {}): SenlyOptions => ({
	database: pgPool,
	redis: redisOver(ioredisRaw),
	...overrides,
});

const context = (
	overrides: { id?: string; adapterOptions?: unknown; version?: string } = {},
) => ({
	adapter: { id: overrides.id ?? "drizzle", options: overrides.adapterOptions },
	version: overrides.version ?? "2026-11-26",
	paymentRegistry: createTestPaymentRegistry(),
	logger: { info: () => {} },
});

const loadBoot = async (): Promise<typeof Boot> => {
	vi.resetModules();
	return import("@/core/telemetry/boot");
};

const fakeTelemetry = () => {
	const recorded: { event: string; properties: unknown }[] = [];
	const created: TelemetryClientOptions[] = [];
	let flushed = 0;
	const create = async (
		clientOptions: TelemetryClientOptions,
	): Promise<TelemetryClient> => {
		created.push(clientOptions);
		return {
			enabled: true,
			debug: false,
			record: (event, properties) => {
				recorded.push({ event, properties });
			},
			flush: async () => {
				flushed++;
			},
		};
	};
	return {
		create,
		recorded,
		created,
		flushes: () => flushed,
	};
};

beforeEach(() => {
	vi.stubEnv("SENLY_INTROSPECT", "");
	vi.stubEnv("SENLY_STUDIO", "");
	vi.stubEnv("NODE_ENV", "development");
	globalThis.__senlyCoreBootSent = undefined;
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("coreBootProperties", () => {
	it("describes a pg pool app with ioredis, plugins and features", async () => {
		const { coreBootProperties } = await loadBoot();
		const properties = coreBootProperties(
			options({
				plugins: [
					defineSenlyPlugin({ id: "better-auth" }),
					defineSenlyPlugin({ id: "tunnel" }),
					defineSenlyPlugin({ id: "acme-internal-billing-sync" }),
				],
				email: {
					send: async () => ({ provider: "resend", accepted: [] }),
					provider: "resend",
				},
				storage: partialFake<NonNullable<SenlyOptions["storage"]>>({}),
				trustedOrigins: ["https://shop.example.com"],
				rateLimit: { enabled: false },
				queueConnection: { host: "localhost", port: 6379 },
				testClocks: true,
			}),
			context(),
		);
		expect(properties).toEqual({
			database: "postgres",
			databaseDriver: "pg",
			redis: "ioredis",
			apiVersion: "2026-11-26",
			providers: ["daraja"],
			plugins: ["better-auth", "tunnel", "custom"],
			features: {
				testClocks: true,
				email: "resend",
				storage: true,
				trustedOrigins: true,
				rateLimitDisabled: true,
				queueConnection: true,
			},
		});
		expect(JSON.stringify(properties)).not.toContain("acme");
		expect(JSON.stringify(properties)).not.toContain("shop.example.com");
	});

	it("reports defaults as off", async () => {
		const { coreBootProperties } = await loadBoot();
		expect(coreBootProperties(options(), context()).features).toEqual({
			testClocks: false,
			email: null,
			storage: false,
			trustedOrigins: false,
			rateLimitDisabled: false,
			queueConnection: false,
		});
	});

	it("names an email adapter without a known provider as custom", async () => {
		const { coreBootProperties } = await loadBoot();
		const properties = coreBootProperties(
			options({
				email: {
					send: async () => ({ provider: "My Mailer!", accepted: [] }),
					provider: "My Mailer!",
				},
			}),
			context(),
		);
		expect(properties.features.email).toBe("custom");
	});

	const from = "Billing <billing@example.test>";
	it.each([
		["aws-ses", () => awsSesAdapter({ from, region: "us-east-1" })],
		["inbound", () => inboundAdapter({ from, apiKey: "inbound_test" })],
		["mailersend", () => mailerSendAdapter({ from, apiKey: "ms_test" })],
		[
			"nodemailer",
			() =>
				nodemailerAdapter({
					from,
					host: "smtp.example.test",
					port: 587,
					auth: { user: "user", pass: "password" },
				}),
		],
		["postmark", () => postmarkAdapter({ from, serverToken: "pm_test" })],
		["resend", () => resendAdapter({ from, apiKey: "re_test" })],
		[
			"sendgrid",
			() =>
				sendgridAdapter({
					from,
					apiKey: `SG.${"a".repeat(22)}.${"b".repeat(43)}`,
				}),
		],
	])(
		"reports the %s adapter built from its factory by name",
		async (name, build) => {
			const { recordCoreBoot } = await loadBoot();
			const telemetry = fakeTelemetry();

			await recordCoreBoot(
				options({ email: build() }),
				context(),
				telemetry.create,
			);

			expect(telemetry.recorded).toEqual([
				{
					event: "core.boot",
					properties: expect.objectContaining({
						features: expect.objectContaining({ email: name }),
					}),
				},
			]);
		},
	);

	it.each([
		[
			"a mysql2 pool",
			{ getConnection: () => ({}) },
			context(),
			["mysql", "mysql2"],
		],
		[
			"a Kysely instance",
			{ db: {}, type: "postgres" },
			context({ id: "kysely" }),
			["postgres", "kysely"],
		],
		[
			"a Kysely MySQL dialect",
			{
				createDriver: () => ({}),
				createAdapter: () => new (class MysqlAdapter {})(),
			},
			context({ id: "kysely" }),
			["mysql", "kysely"],
		],
		[
			"a drizzle adapter factory",
			() => ({}),
			context({ id: "drizzle", adapterOptions: { provider: "mysql" } }),
			["mysql", "drizzle"],
		],
		[
			"a custom adapter factory",
			() => ({}),
			context({ id: "prisma" }),
			[null, "other"],
		],
	])("reads the database from %s", async (_, database, ctx, expected) => {
		const { coreBootProperties } = await loadBoot();
		// SAFETY: each table row supplies a runtime database shape accepted by coreBootProperties.
		const properties = coreBootProperties(
			options({ database: database as SenlyOptions["database"] }),
			ctx,
		);
		expect([properties.database, properties.databaseDriver]).toEqual(expected);
	});

	it("tells Upstash from ioredis and anything else", async () => {
		const { coreBootProperties } = await loadBoot();
		expect(
			coreBootProperties(options({ redis: redisOver(upstashRaw) }), context())
				.redis,
		).toBe("upstash");
		expect(
			coreBootProperties(options({ redis: redisOver({}) }), context()).redis,
		).toBe("other");
	});
});

describe("recordCoreBoot", () => {
	it("records and flushes core.boot once per process", async () => {
		const { recordCoreBoot } = await loadBoot();
		const telemetry = fakeTelemetry();

		await Promise.all([
			recordCoreBoot(options(), context(), telemetry.create),
			recordCoreBoot(options(), context(), telemetry.create),
		]);

		expect(telemetry.flushes()).toBe(1);
		expect(telemetry.recorded).toEqual([
			{
				event: "core.boot",
				properties: expect.objectContaining({ database: "postgres" }),
			},
		]);
		expect(telemetry.created).toEqual([
			expect.objectContaining({ packageName: "@senly/core" }),
		]);
		expect(telemetry.created[0]?.senlyVersion).toMatch(/^\d+\.\d+\.\d+/);
	});

	it("still sends once after the module is loaded again, as bun --hot does", async () => {
		const telemetry = fakeTelemetry();

		await (
			await loadBoot()
		).recordCoreBoot(options(), context(), telemetry.create);
		await (
			await loadBoot()
		).recordCoreBoot(options(), context(), telemetry.create);

		expect(telemetry.recorded).toHaveLength(1);
	});

	it("passes createSenly's telemetry option to the client", async () => {
		const { recordCoreBoot } = await loadBoot();
		const telemetry = fakeTelemetry();

		await recordCoreBoot(
			options({ telemetry: { enabled: false, debug: true } }),
			context(),
			telemetry.create,
		);

		expect(telemetry.created[0]).toMatchObject({ enabled: false, debug: true });
	});

	it.each(["SENLY_INTROSPECT", "SENLY_STUDIO"])(
		"records nothing when %s=1",
		async (name) => {
			vi.stubEnv(name, "1");
			const { recordCoreBoot } = await loadBoot();
			const telemetry = fakeTelemetry();

			await recordCoreBoot(options(), context(), telemetry.create);

			expect(telemetry.created).toEqual([]);
		},
	);

	it.each(["production", "test", ""])(
		"records nothing when NODE_ENV is %j",
		async (nodeEnv) => {
			vi.stubEnv("NODE_ENV", nodeEnv);
			const { recordCoreBoot } = await loadBoot();
			const telemetry = fakeTelemetry();

			await recordCoreBoot(options(), context(), telemetry.create);

			expect(telemetry.created).toEqual([]);
		},
	);

	it("resolves when the client fails to start", async () => {
		const { recordCoreBoot } = await loadBoot();

		await expect(
			recordCoreBoot(options(), context(), () =>
				Promise.reject(new Error("no disk")),
			),
		).resolves.toBeUndefined();
	});

	it("resolves when the options can't be read", async () => {
		const { recordCoreBoot } = await loadBoot();
		const telemetry = fakeTelemetry();
		const broken = options({
			redis: partialFake<SenlyOptions["redis"]>({
				getRawClient: () => {
					throw new Error("closed");
				},
			}),
		});

		await expect(
			recordCoreBoot(broken, context(), telemetry.create),
		).resolves.toBeUndefined();
	});
});
