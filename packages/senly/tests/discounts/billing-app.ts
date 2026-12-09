import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { generateSQL, generateTriggers } from "@senly/schema/engine";
import { Redis } from "ioredis";
import { createPool, type Pool, type RowDataPacket } from "mysql2/promise";

import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createMySqlRuntime } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
import { createSenly } from "@/core/init";
import { resetRedis } from "@/core/redis";
import { tunnelEventsToken } from "@/core/security";
import type { PaymentContext } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	createMySQLHarness,
	integrationUnavailableReason as mysqlUnavailableReason,
} from "@/test-support/mysql-harness";
import { partialFake } from "@/test-support/partial-fake";
import {
	createTestRedis,
	redisUnavailableReason,
	type TestRedis,
} from "@/test-support/redis-harness";
import {
	createTestClockApp,
	type ApiResult,
	type JsonObject,
	type TestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

export type Dialect = "pg" | "mysql";

export const DIALECTS: Dialect[] = ["pg", "mysql"];

export const billingAppUnavailable = (): string | null =>
	testClockUnavailable() ??
	mysqlUnavailableReason() ??
	redisUnavailableReason();

export interface BillingApp {
	dialect: Dialect;
	senly: Payment<SenlyOptions>;
	context: PaymentContext;
	// STRUCTURAL: body is serialized with JSON.stringify for any route payload.
	request: <T = JsonObject>(
		method: string,
		path: string,
		body?: unknown,
		idempotencyKey?: string | null,
	) => Promise<ApiResult<T>>;
	rows: <T extends object>(sql: string, params?: unknown[]) => Promise<T[]>;
	logged: () => unknown[];
	clocks?: TestClockApp;
	teardown: () => Promise<void>;
}

const BASE_URL = "http://localhost:3000";
const SECRET =
	"7a1c3e5f9b2d4a6c8e0f1b3d5a7c9e2f4b6d8a0c1e3f5a7b9d2c4e6f8a0b1c3d";

const ENV_OVERRIDES = {
	NODE_ENV: "development",
	SENLY_STUDIO: undefined,
	SENLY_SECRET: SECRET,
	DARAJA_CONSUMER_KEY: "test-consumer-key",
	DARAJA_CONSUMER_SECRET: "test-consumer-secret",
	DARAJA_BUSINESS_SHORT_CODE: "174379",
	DARAJA_PASS_KEY: "test-pass-key",
} satisfies Record<string, string | undefined>;

const startPostgres = async (
	plugins: SenlyOptions["plugins"],
): Promise<BillingApp> => {
	const clocks = await createTestClockApp({ plugins });
	return {
		dialect: "pg",
		senly: clocks.senly,
		context: clocks.context,
		request: clocks.request,
		rows: async <T extends object>(sql: string, params: unknown[] = []) => {
			let index = 0;
			const text = sql.replace(/\?/g, () => `$${(index += 1)}`);
			// SAFETY: callers specify the row shape T matching their SELECT query.
			return (await clocks.database.pool.query(text, params)).rows as T[];
		},
		logged: () => [],
		clocks,
		teardown: () => clocks.teardown(),
	};
};

const startMysql = async (
	plugins: SenlyOptions["plugins"],
): Promise<BillingApp> => {
	const savedEnv: Record<string, string | undefined> = {};
	for (const [key, value] of Object.entries(ENV_OVERRIDES)) {
		savedEnv[key] = process.env[key];
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	const restoreEnv = () => {
		for (const [key, value] of Object.entries(savedEnv)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	};
	const harness = await createMySQLHarness();
	let redisHandle: TestRedis | undefined;
	let client: Redis | undefined;
	let senly: Payment<SenlyOptions> | undefined;
	let pool: Pool | undefined;
	const stop = async () => {
		await senly?.close();
		resetRedis();
		client?.disconnect();
		await redisHandle?.teardown().catch(() => {});
		await pool?.end().catch(() => {});
		await harness.teardown().catch(() => {});
		restoreEnv();
	};
	try {
		await harness.apply(
			generateSQL({ dialect: "mysql", schema: senlySchema }).sql,
		);
		await harness.apply(
			generateTriggers({ dialect: "mysql", schema: senlySchema }).sql,
		);
		const mysqlPool = createPool({
			...harness.connectionOptions,
			connectionLimit: 60,
		});
		pool = mysqlPool;
		const runtime = await createMySqlRuntime(mysqlPool, {
			portableSchema: senlySchema,
		});
		const adapter = drizzleAdapter(runtime)(
			partialFake<SenlyOptions>({ version: DEFAULT_VERSION }),
		);
		redisHandle = await createTestRedis();
		client = new Redis({
			host: redisHandle.host,
			port: redisHandle.port,
			lazyConnect: true,
			maxRetriesPerRequest: null,
		});
		await client.connect();
		resetRedis();
		const logs: unknown[] = [];
		const started = createSenly<SenlyOptions>({
			appName: "billing-app-mysql",
			logger: {
				pipeline: false,
				drains: [
					(event) => {
						logs.push(event);
					},
				],
			},
			baseURL: BASE_URL,
			version: DEFAULT_VERSION,
			database: () => adapter,
			redis: ioRedisAdapter({ client }),
			rateLimit: { enabled: false },
			plugins,
		});
		senly = started;
		const context = await started.$context;

		// STRUCTURAL: body is serialized with JSON.stringify for any route payload.
		const request = async <T = JsonObject>(
			method: string,
			path: string,
			body?: unknown,
			idempotencyKey?: string | null,
		): Promise<ApiResult<T>> => {
			const response = await started.handler(
				new Request(`${BASE_URL}/api/billing${path}`, {
					method,
					headers: {
						"content-type": "application/json",
						...(idempotencyKey !== null && {
							"idempotency-key": idempotencyKey ?? crypto.randomUUID(),
						}),
						authorization: `Bearer ${tunnelEventsToken(SECRET)}`,
					},
					...(body !== undefined && { body: JSON.stringify(body) }),
				}),
			);
			const contentType = response.headers.get("content-type");
			const text = contentType?.includes("json") ? await response.text() : "";
			// SAFETY: callers specify the response JSON shape T for the route they call.
			const json = (text ? JSON.parse(text) : null) as T;
			return {
				status: response.status,
				json,
				contentType,
			};
		};

		return {
			dialect: "mysql",
			senly: started,
			context,
			request,
			rows: async <T extends object>(sql: string, params: unknown[] = []) => {
				const [result] = await mysqlPool.query<(T & RowDataPacket)[]>(
					sql.replace(/\$\d+/g, "?"),
					params,
				);
				return result;
			},
			logged: () => logs,
			teardown: stop,
		};
	} catch (error) {
		await stop();
		throw error;
	}
};

export const startBillingApp = (
	dialect: Dialect,
	plugins?: SenlyOptions["plugins"],
): Promise<BillingApp> =>
	dialect === "pg" ? startPostgres(plugins) : startMysql(plugins);
