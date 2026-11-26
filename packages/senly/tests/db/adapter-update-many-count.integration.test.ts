import { generateSQL, generateTriggers } from "@senly/schema/engine";
import { Kysely, PostgresDialect } from "kysely";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { kyselyAdapter } from "@/core/db/adapters/kysely-adapter/kysely-adapter";
import type { MySqlPool } from "@/core/db/runtime";
import { createMySqlRuntime } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
import { resolveRetentionOptions, runRetentionPurge } from "@/core/retention";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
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

const options = partialFake<SenlyOptions>({ version: "2026-11-26" });

describe.skipIf((pgUnavailableReason() ?? mysqlUnavailableReason()) !== null)(
	"adapter updateMany",
	() => {
		let pg: TestDatabase;
		let mysql: MySQLHarness;
		const built = {} as Record<"mysql" | "kysely", DBAdapter<SenlyOptions>>;

		const adapters: Array<[string, () => DBAdapter<SenlyOptions>]> = [
			["drizzle pg", () => pg.adapter],
			["drizzle mysql", () => built.mysql],
			["kysely pg", () => built.kysely],
		];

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
			built.mysql = drizzleAdapter(
				await createMySqlRuntime(mysql.pool as unknown as MySqlPool, {
					portableSchema: senlySchema,
				}),
			)(options) as DBAdapter<SenlyOptions>;
			built.kysely = kyselyAdapter(
				new Kysely({ dialect: new PostgresDialect({ pool: pg.pool }) }),
			)(options);
		}, 240_000);

		afterAll(async () => {
			await Promise.allSettled([pg?.teardown(), mysql?.teardown()]);
		}, 60_000);

		describe.each(adapters)("%s", (_name, adapterOf) => {
			it("updateMany resolves to the number of rows it changed", async () => {
				const adapter = adapterOf();
				const internal = createInternalAdapter(adapter);
				const ids: string[] = [];
				for (let n = 0; n < 3; n++) {
					const tag = uuidv7();
					const customer = await internal.createCustomer({
						email: `count-${tag}@example.com`,
						first_name: "Akinyi",
					});
					ids.push(customer.id.replace(/^cus_/, ""));
				}

				const changed = await adapter.updateMany({
					model: "customers",
					where: [{ field: "id", value: ids, operator: "in" }],
					update: { first_name: "Achieng" },
				});

				expect(changed).toBe(3);
			});

			it("a retention purge reports how many event payloads it redacted", async () => {
				const adapter = adapterOf();
				const internal = createInternalAdapter(adapter);
				// SAFETY: the event payload shape is irrelevant to redaction; any stored event is purged.
				await internal.createEvent({
					type: "customer.created",
					data: { customer: { id: "cus_retention" } },
					object_type: "customer",
					object_id: "cus_retention",
					api_version: "2026-11-26",
					request_id: `req_${uuidv7()}`,
				} as never);
				const now = new Date(Date.now() + 40 * 24 * 60 * 60 * 1000);

				const counts = await runRetentionPurge(
					{ internalAdapter: internal },
					{
						now,
						retention: resolveRetentionOptions(undefined),
						batchSize: 500,
						maxBatches: 3,
					},
				);

				expect(counts.event_data).toBeTypeOf("number");
				expect(counts.event_data).toBeGreaterThanOrEqual(1);
			});
		});
	},
);
