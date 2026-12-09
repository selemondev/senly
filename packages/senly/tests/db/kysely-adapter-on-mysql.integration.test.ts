import { generateSQL, generateTriggers } from "@senly/schema/engine";
import { Kysely, MysqlDialect } from "kysely";
import { createPool } from "mysql2";
import type { Pool as CallbackPool } from "mysql2";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runWithTransaction } from "@/core/context/transaction";
import { getAdapter } from "@/core/db/adapters/get-adapter";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { senlySchema } from "@/core/db/schema";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import type { MySQLHarness } from "@/test-support/mysql-harness";
import {
	createMySQLHarness,
	integrationUnavailableReason,
} from "@/test-support/mysql-harness";
import { partialFake } from "@/test-support/partial-fake";

const declaredDatabase = <T extends { type: "postgres" }>(
	config: T,
	runtimeType: string,
): T => Object.assign(config, { type: runtimeType });

describe.skipIf(integrationUnavailableReason() !== null)(
	"the Kysely adapter on MySQL",
	() => {
		let mysql: MySQLHarness;
		let callbackPool: CallbackPool;
		let kysely: Kysely<Record<string, never>>;

		beforeAll(async () => {
			mysql = await createMySQLHarness();
			await mysql.apply(
				generateSQL({ dialect: "mysql", schema: senlySchema }).sql,
			);
			await mysql.apply(
				generateTriggers({ dialect: "mysql", schema: senlySchema }).sql,
			);
			const { host, port, user, password, database } = mysql.connection.config;
			callbackPool = createPool({
				host,
				port,
				user,
				password,
				database,
				connectionLimit: 5,
			});
			kysely = new Kysely({
				dialect: new MysqlDialect({ pool: callbackPool }),
			});
		}, 600_000);

		afterAll(async () => {
			await kysely?.destroy().catch(() => {});
			await mysql?.teardown();
		}, 60_000);

		const startup = async () => {
			try {
				const { adapter } = await getAdapter(
					partialFake<SenlyOptions>({
						version: "2026-11-26",
						database: declaredDatabase(
							{ db: kysely, type: "postgres" },
							"mysql",
						),
					}),
				);
				return { adapter, refusal: null };
			} catch (error) {
				return { adapter: null, refusal: error };
			}
		};

		const adapterChecks = async (adapter: DBAdapter<SenlyOptions>) => {
			const internal = createInternalAdapter(adapter);
			const failures: string[] = [];
			const check = async (name: string, run: () => Promise<void>) => {
				try {
					await run();
				} catch (error) {
					failures.push(`${name}: ${String(error).slice(0, 160)}`);
				}
			};
			let customerId = "";
			await check("create returns the stored row", async () => {
				const customer = await internal.createCustomer({
					email: "kysely-mysql@example.com",
					first_name: "Wambui",
				});
				customerId = customer.id.replace(/^[a-z]+_/, "");
				expect(customer.first_name).toBe("Wambui");
			});
			await check("findOne reads it back", async () => {
				const row = await adapter.findOne({
					model: "customers",
					where: [{ field: "id", value: customerId }],
				});
				expect(row?.email).toBe("kysely-mysql@example.com");
			});
			await check("update returns the changed row", async () => {
				const row = await adapter.update({
					model: "customers",
					where: [{ field: "id", value: customerId }],
					update: { first_name: "Njeri" },
				});
				expect(row?.first_name).toBe("Njeri");
			});
			await check("increment returns the new value", async () => {
				const balance = await adapter.increment({
					model: "customers",
					where: [{ field: "id", value: customerId }],
					field: "balance",
					by: 500,
				});
				expect(balance).toBe(500);
			});
			await check("findMany with a limit and sort", async () => {
				const rows = await adapter.findMany({
					model: "customers",
					limit: 5,
					sortBy: { field: "id", direction: "desc" },
				});
				expect(rows).toHaveLength(1);
			});
			await check("count", async () => {
				expect(await adapter.count({ model: "customers" })).toBe(1);
			});
			await check("a transaction that throws is rolled back", async () => {
				await runWithTransaction(adapter, async () => {
					await internal.createCustomer({
						email: "kysely-mysql-rollback@example.com",
						first_name: "Rolled",
					});
					throw new Error("abort");
				}).catch(() => undefined);
				expect(
					await adapter.count({
						model: "customers",
						where: [
							{ field: "email", value: "kysely-mysql-rollback@example.com" },
						],
					}),
				).toBe(0);
			});
			return failures;
		};

		it("either refuses to start with a message naming MySQL and Kysely, or passes the adapter checks", async () => {
			const { adapter, refusal } = await startup();

			if (refusal !== null) {
				const message =
					refusal instanceof Error ? refusal.message : String(refusal);
				expect(message).toMatch(/mysql/i);
				expect(message).toMatch(/kysely/i);
				return;
			}

			expect(await adapterChecks(adapter!)).toEqual([]);
		}, 120_000);

		it.each<[string, () => SenlyOptions["database"]]>([
			["a MySQL dialect", () => new MysqlDialect({ pool: callbackPool })],
			[
				"a MySQL dialect with a declared type",
				() =>
					declaredDatabase(
						{
							dialect: new MysqlDialect({ pool: callbackPool }),
							type: "postgres",
						},
						"mysql",
					),
			],
			[
				"a Kysely instance on a MySQL dialect declared as postgres",
				() => ({
					db: new Kysely<Record<string, never>>({
						dialect: new MysqlDialect({ pool: callbackPool }),
					}),
					type: "postgres",
				}),
			],
		])(
			"refuses %s at startup with a message naming Kysely and MySQL",
			async (_name, database) => {
				await expect(
					getAdapter(
						partialFake<SenlyOptions>({
							version: "2026-11-26",
							database: database(),
						}),
					),
				).rejects.toThrow(/Kysely adapter on MySQL/);
			},
		);
	},
);
