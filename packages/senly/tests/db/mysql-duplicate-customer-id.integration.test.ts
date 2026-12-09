import { ApiError, EndpointError } from "@senly/errors";
import { generateSQL, generateTriggers } from "@senly/schema/engine";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { createCustomer } from "@/core/api/routes/customers/index";
import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import type { DatabaseRuntime } from "@/core/db/runtime";
import { createMySqlRuntime, createPostgresRuntime } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
import type { PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import type { MySQLHarness } from "@/test-support/mysql-harness";
import {
	createMySQLHarness,
	integrationUnavailableReason as mysqlUnavailableReason,
} from "@/test-support/mysql-harness";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason as pgUnavailableReason,
} from "@/test-support/pg-harness";

const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

const silent = {
	debug: () => {},
	info: () => {},
	warn: () => {},
	error: () => {},
};

const contextFor = (runtime: DatabaseRuntime): PaymentContext => {
	const options = partialFake<SenlyOptions>({ version: DEFAULT_VERSION });
	// SAFETY: the drizzle factory returns the adapter for these options.
	const adapter = drizzleAdapter(runtime)(options) as DBAdapter<SenlyOptions>;
	return partialFake<PaymentContext>({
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
	});
};

describe.skipIf((pgUnavailableReason() ?? mysqlUnavailableReason()) !== null)(
	"creating a customer with an id that already exists",
	() => {
		let pg: TestDatabase;
		let mysql: MySQLHarness;
		const contexts: Partial<Record<"postgres" | "mysql", PaymentContext>> = {};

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
				await createMySqlRuntime(mysql.pool, {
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
				// SAFETY: better-call endpoints are callable directly with an input object.
				const endpoint = createCustomer(rateLimiters) as DirectEndpoint;
				const context = contexts[dialect];
				if (!context) throw new Error(`missing ${dialect} context`);
				const id = uuidv7();
				const call = (n: number) =>
					endpoint({
						method: "POST",
						body: {
							id,
							email: `dup-${dialect}-${n}-${id}@example.com`,
							first_name: "Otieno",
						},
						context,
						request: new Request("https://merchant.example.com/customers", {
							method: "POST",
						}),
					});
				await call(1);
				let second: string;
				try {
					await call(2);
					second = "created";
				} catch (error) {
					const cause = error instanceof EndpointError ? error.cause : error;
					second =
						cause instanceof ApiError
							? `${cause.statusCode} ${cause.errorCode}`
							: String(cause);
				}
				expect(second).toBe("409 CUSTOMER_ALREADY_EXISTS");
			},
		);
	},
);
