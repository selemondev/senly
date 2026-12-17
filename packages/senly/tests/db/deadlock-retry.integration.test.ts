import { generateSQL, generateTriggers } from "@senly/schema/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runWithTransaction } from "@/core/context/transaction";
import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { getAdapterOperations } from "@/core/db/hooks";
import { createMySqlRuntime } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
import { stripPrefix } from "@/core/db/utils";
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
	"a deadlocked transaction is retried",
	() => {
		let pg: TestDatabase;
		let mysql: MySQLHarness;
		let mysqlAdapter: DBAdapter<SenlyOptions>;

		const adapters: Array<[string, () => DBAdapter<SenlyOptions>]> = [
			["drizzle pg", () => pg.adapter],
			["drizzle mysql", () => mysqlAdapter],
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
			// SAFETY: drizzleAdapter's factory returns the DBAdapter its options describe.
			mysqlAdapter = drizzleAdapter(
				await createMySqlRuntime(mysql.pool, {
					portableSchema: senlySchema,
				}),
			)(options) as DBAdapter<SenlyOptions>;
		}, 240_000);

		afterAll(async () => {
			await Promise.allSettled([pg?.teardown(), mysql?.teardown()]);
		}, 60_000);

		it.each(adapters)(
			"%s: two transactions that lock two customers in opposite order both commit",
			async (_name, adapterOf) => {
				const adapter = adapterOf();
				const internal = createInternalAdapter(adapter);
				const stamp = Date.now();
				const [first, second] = await Promise.all(
					["a", "b"].map((tag) =>
						internal.createCustomer({
							email: `deadlock-${tag}-${stamp}@example.com`,
							first_name: "Njeri",
						}),
					),
				);
				const ids = [first!, second!].map((customer) =>
					stripPrefix(customer.id),
				);
				const { update } = getAdapterOperations(adapter);
				const firstLocked = Promise.withResolvers<void>();
				const secondLocked = Promise.withResolvers<void>();

				const lockInOrder = (
					order: [string, string],
					mine: PromiseWithResolvers<void>,
					theirs: PromiseWithResolvers<void>,
					name: string,
				) =>
					runWithTransaction(adapter, async () => {
						await update("customers", [{ field: "id", value: order[0] }], {
							first_name: name,
						});
						mine.resolve();
						await theirs.promise;
						await update("customers", [{ field: "id", value: order[1] }], {
							first_name: name,
						});
					});

				const results = await Promise.allSettled([
					lockInOrder([ids[0]!, ids[1]!], firstLocked, secondLocked, "Wairimu"),
					lockInOrder([ids[1]!, ids[0]!], secondLocked, firstLocked, "Wambui"),
				]);

				expect(
					results.map((result) =>
						result.status === "rejected"
							? String(
									result.reason instanceof Error
										? `${result.reason.message} / ${String(result.reason.cause)}`
										: result.reason,
								)
							: "committed",
					),
				).toEqual(["committed", "committed"]);
			},
			120_000,
		);
	},
);
