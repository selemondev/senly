import { ApiError, EndpointError } from "@senly/errors";
import { generateSQL, generateTriggers } from "@senly/schema/engine";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { createCustomer } from "@/core/api/routes/customers/index";
import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import type { DatabaseRuntime, MySqlPool } from "@/core/db/runtime";
import { createMySqlRuntime, createPostgresRuntime } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
import type { PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { MySQLHarness } from "@/test-support/mysql-harness";
import {
	createMySQLHarness,
	integrationUnavailableReason as mysqlUnavailableReason,
} from "@/test-support/mysql-harness";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason as pgUnavailableReason,
} from "@/test-support/pg-harness";

const passthrough = createPaymentMiddleware(async () => ({}));
// SAFETY: every limiter slot takes the same pass-through middleware.
const rateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

const silent = {
	debug: () => {},
	info: () => {},
	warn: () => {},
	error: () => {},
};

const contextFor = (runtime: DatabaseRuntime): PaymentContext => {
	// SAFETY: the route reads only the version from options.
	const options = { version: DEFAULT_VERSION } as unknown as SenlyOptions;
	// SAFETY: the drizzle factory returns the adapter for these options.
	const adapter = drizzleAdapter(runtime)(options) as DBAdapter<SenlyOptions>;
	// SAFETY: customer creation touches only these context fields.
	return {
		options,
		version: DEFAULT_VERSION,
		appName: "duplicate-id",
		baseURL: "https://merchant.example.com",
		adapter,
		internalAdapter: createInternalAdapter(adapter),
		runtimeEvents: { emit: <T>(value: T) => value },
		plugins: [],
		pluginEvents: {},
		logger: silent,
	} as unknown as PaymentContext;
};

describe.skipIf((pgUnavailableReason() ?? mysqlUnavailableReason()) !== null)(
	"creating a customer with an id that already exists",
	() => {
		let pg: TestDatabase;
		let mysql: MySQLHarness;
		const contexts = {} as Record<"postgres" | "mysql", PaymentContext>;

		beforeAll(async () => {
			[pg, mysql] = await Promise.all([
				createTestDatabase(),
				createMySQLHarness(),
			]);
			await mysql.apply(
				generateSQL({ dialect: "mysql", schema: senlySchema }).sql,
			);
			await mysql.apply(
				generateTriggers({ dialect: "mysql", schema: senlySchema }).sql,
			);
			contexts.postgres = contextFor(
				await createPostgresRuntime(pg.pool, { portableSchema: senlySchema }),
			);
			contexts.mysql = contextFor(
				await createMySqlRuntime(mysql.pool as unknown as MySqlPool, {
					portableSchema: senlySchema,
				}),
			);
		}, 240_000);

		afterAll(async () => {
			await Promise.allSettled([pg?.teardown(), mysql?.teardown()]);
		}, 60_000);

		it.each(["postgres", "mysql"] as const)(
			"%s: answers 409 CUSTOMER_ALREADY_EXISTS",
			async (dialect) => {
				// SAFETY: endpoints are callable directly with an input object.
				const endpoint = createCustomer(rateLimiters) as unknown as (
					input: Record<string, unknown>,
				) => Promise<unknown>;
				const id = uuidv7();
				const call = (n: number) =>
					endpoint({
						method: "POST",
						body: {
							id,
							email: `dup-${dialect}-${n}-${id}@example.com`,
							first_name: "Otieno",
						},
						context: contexts[dialect],
						request: new Request("https://merchant.example.com/customers", {
							method: "POST",
						}),
					});
				await call(1);
				const second = await call(2).then(
					() => "created",
					(error: unknown) => {
						const cause = error instanceof EndpointError ? error.cause : error;
						return cause instanceof ApiError
							? `${cause.statusCode} ${cause.errorCode}`
							: String(cause);
					},
				);
				expect(second).toBe("409 CUSTOMER_ALREADY_EXISTS");
			},
		);
	},
);
