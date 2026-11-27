import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { generateSQL, generateTriggers } from "@senly/schema/engine";
import { Redis } from "ioredis";
import { createPool, type Pool } from "mysql2/promise";

import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import type { MySqlPool } from "@/core/db/runtime";
import { createMySqlRuntime } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
import { createSenly } from "@/core/init";
import { resetRedis } from "@/core/redis";
import { tunnelEventsToken } from "@/core/security";
import type { PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	createMySQLHarness,
	integrationUnavailableReason as mysqlUnavailableReason,
} from "@/test-support/mysql-harness";
import {
	createTestRedis,
	redisUnavailableReason,
	type TestRedis,
} from "@/test-support/redis-harness";
import {
	createTestClockApp,
	type ApiResult,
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
	request: <T = Record<string, unknown>>(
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

const ENV_OVERRIDES: Record<string, string | undefined> = {
	NODE_ENV: "development",
	SENLY_STUDIO: undefined,
	SENLY_WEBHOOK_SECRET: SECRET,
	DARAJA_CONSUMER_KEY: "test-consumer-key",
	DARAJA_CONSUMER_SECRET: "test-consumer-secret",
	DARAJA_BUSINESS_SHORT_CODE: "174379",
	DARAJA_PASS_KEY: "test-pass-key",
};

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
		const queues = await senly?.$queues;
		await Promise.allSettled(
			Object.values(queues ?? {}).map((queue) => queue.close()),
		);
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
		const { config } = harness.connection as unknown as {
			config: {
				host: string;
				port: number;
				user: string;
				password: string;
				database: string;
			};
		};
		const mysqlPool = createPool({
			host: config.host,
			port: config.port,
			user: config.user,
			password: config.password,
			database: config.database,
			connectionLimit: 60,
		});
		pool = mysqlPool;
		const runtime = await createMySqlRuntime(
			mysqlPool as unknown as MySqlPool,
			{ portableSchema: senlySchema },
		);
		const adapter = drizzleAdapter(runtime)({
			version: DEFAULT_VERSION,
		} as unknown as SenlyOptions) as DBAdapter<SenlyOptions>;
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

		const request = async <T = Record<string, unknown>>(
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
			return {
				status: response.status,
				json: (text ? JSON.parse(text) : null) as T,
				contentType,
			};
		};

		return {
			dialect: "mysql",
			senly: started,
			context,
			request,
			rows: async <T extends object>(sql: string, params: unknown[] = []) => {
				const [result] = await mysqlPool.query(
					sql.replace(/\$\d+/g, "?"),
					params as never[],
				);
				return result as unknown as T[];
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
