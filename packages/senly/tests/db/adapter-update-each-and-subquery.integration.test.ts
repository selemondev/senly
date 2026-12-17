import { generateSQL, generateTriggers } from "@senly/schema/engine";
import { Kysely, PostgresDialect } from "kysely";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { kyselyAdapter } from "@/core/db/adapters/kysely-adapter/kysely-adapter";
import { getAdapterOperations } from "@/core/db/hooks";
import { createMySqlRuntime } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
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
	"adapter updateEach and subquery filters",
	() => {
		let pg: TestDatabase;
		let mysql: MySQLHarness;
		let mysqlAdapter: DBAdapter<SenlyOptions>;
		let kyselyPgAdapter: DBAdapter<SenlyOptions>;

		const adapters: Array<[string, () => DBAdapter<SenlyOptions>]> = [
			["drizzle pg", () => pg.adapter],
			["drizzle mysql", () => mysqlAdapter],
			["kysely pg", () => kyselyPgAdapter],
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
			const runtime = await createMySqlRuntime(
				// SAFETY: mysql2's promise Pool is the driver createMySqlRuntime wraps.
				mysql.pool as never,
				{ portableSchema: senlySchema },
			);
			// SAFETY: the drizzle factory builds a DBAdapter over the SenlyOptions it is given.
			mysqlAdapter = drizzleAdapter(runtime)(
				options,
			) as DBAdapter<SenlyOptions>;
			kyselyPgAdapter = kyselyAdapter(
				new Kysely({ dialect: new PostgresDialect({ pool: pg.pool }) }),
			)(options);
		}, 240_000);

		afterAll(async () => {
			await Promise.allSettled([pg?.teardown(), mysql?.teardown()]);
		}, 60_000);

		describe.each(adapters)("%s", (_name, adapterOf) => {
			const seedCustomers = async (adapter: DBAdapter<SenlyOptions>) => {
				const internal = createInternalAdapter(adapter);
				const tag = uuidv7();
				const ids: string[] = [];
				for (const firstName of ["Akinyi", "Baraka", "Chebet"]) {
					const customer = await internal.createCustomer({
						email: `${firstName.toLowerCase()}-${tag}@example.com`,
						first_name: firstName,
						last_name: "Otieno",
					});
					ids.push(customer.id);
				}
				return { tag, ids };
			};

			it("updateEach writes each row its own values in one statement and skips rows the guard excludes", async () => {
				const adapter = adapterOf();
				const { findOne, update, updateEach } = getAdapterOperations(adapter);
				const {
					ids: [akinyi, baraka, chebet],
				} = await seedCustomers(adapter);
				if (!akinyi || !baraka || !chebet) throw new Error("no customers");
				await update("customers", [{ field: "id", value: chebet }], {
					deleted: true,
				});
				const deletedAt = new Date("2026-11-28T09:30:00.000Z");

				const written = await updateEach(
					"customers",
					[{ field: "deleted", value: false }],
					[
						{
							key: akinyi,
							update: {
								first_name: "Wanjiru",
								metadata: { tier: "gold", tags: ["vip", "nairobi"] },
								deleted_at: deletedAt,
							},
						},
						{ key: baraka, update: { last_name: null, metadata: {} } },
						{ key: chebet, update: { first_name: "Njeri" } },
					],
				);

				expect(written).toBe(2);
				const [first, second, third] = await Promise.all(
					[akinyi, baraka, chebet].map((id) =>
						findOne("customers", [{ field: "id", value: id }]),
					),
				);
				expect(first).toMatchObject({
					first_name: "Wanjiru",
					last_name: "Otieno",
					metadata: { tier: "gold", tags: ["vip", "nairobi"] },
				});
				expect(first?.deleted_at?.getTime()).toBe(deletedAt.getTime());
				expect(second).toMatchObject({
					first_name: "Baraka",
					last_name: null,
					metadata: {},
					deleted_at: null,
				});
				expect(third).toMatchObject({ first_name: "Chebet" });
			});

			it("filters by an in or not_in subquery on another select", async () => {
				const adapter = adapterOf();
				const { findMany } = getAdapterOperations(adapter);
				const { tag, ids } = await seedCustomers(adapter);
				const named = {
					model: "customers" as const,
					field: "id",
					where: [
						{ field: "email", value: `baraka-${tag}@example.com` },
						{ field: "id", value: ids, operator: "in" as const },
					],
				};

				const inside = await findMany("customers", [
					{ field: "id", value: named, operator: "in" },
				]);
				const outside = await findMany(
					"customers",
					[
						{ field: "id", value: ids, operator: "in" },
						{ field: "id", value: named, operator: "not_in" },
					],
					{ sortBy: { field: "first_name", direction: "asc" } },
				);

				expect(inside.map((row) => row.first_name)).toEqual(["Baraka"]);
				expect(outside.map((row) => row.first_name)).toEqual([
					"Akinyi",
					"Chebet",
				]);
			});
		});
	},
);
