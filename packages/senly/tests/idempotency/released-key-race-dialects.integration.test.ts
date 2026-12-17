import { IdempotencyInProgressError } from "@senly/errors";
import { generateSQL, generateTriggers } from "@senly/schema/engine";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { runWithTransaction } from "@/core/context/transaction";
import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import type { DatabaseRuntime } from "@/core/db/runtime";
import { createMySqlRuntime, createPostgresRuntime } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
import { claimIdempotencyRecord } from "@/core/idempotency";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import {
	createMySQLHarness,
	integrationUnavailableReason as mysqlUnavailableReason,
} from "@/test-support/mysql-harness";
import { partialFake } from "@/test-support/partial-fake";
import {
	createTestDatabase,
	integrationUnavailableReason as pgUnavailableReason,
} from "@/test-support/pg-harness";

const REQUESTS = 20;
const ROUNDS = 10;

// STRUCTURAL: walks arbitrary thrown Error cause chains from Promise.allSettled.
const describeFailure = (reason: unknown): string => {
	const chain: string[] = [];
	for (
		let current: unknown = reason;
		current instanceof Error;
		current = current.cause
	) {
		const code = "code" in current ? current.code : "";
		const errno = "errno" in current ? current.errno : "";
		chain.push(`${current.name} ${String(code ?? "")} ${String(errno ?? "")}`);
	}
	return chain.join(" <- ");
};

interface Store {
	adapter: DBAdapter<SenlyOptions>;
	internalAdapter: InternalAdapter;
	teardown: () => Promise<void>;
}

const storeFor = (
	runtime: DatabaseRuntime,
	teardown: () => Promise<void>,
): Store => {
	// SAFETY: the idempotency store reads only the version from options.
	const options = partialFake<SenlyOptions>({ version: "2026-11-26" });
	// SAFETY: the drizzle factory returns the adapter for these options.
	const adapter = drizzleAdapter(runtime)(options) as DBAdapter<SenlyOptions>;
	return { adapter, internalAdapter: createInternalAdapter(adapter), teardown };
};

const openPostgres = async (): Promise<Store> => {
	const pg = await createTestDatabase();
	return storeFor(
		await createPostgresRuntime(pg.pool, { portableSchema: senlySchema }),
		() => pg.teardown(),
	);
};

const openMySql = async (): Promise<Store> => {
	const mysql = await createMySQLHarness();
	await mysql.apply(generateSQL({ dialect: "mysql", schema: senlySchema }).sql);
	await mysql.apply(
		generateTriggers({ dialect: "mysql", schema: senlySchema }).sql,
	);
	return storeFor(
		await createMySqlRuntime(mysql.pool, {
			portableSchema: senlySchema,
		}),
		() => mysql.teardown(),
	);
};

const DIALECTS = [
	["postgres", openPostgres, pgUnavailableReason],
	["mysql", openMySql, mysqlUnavailableReason],
] as const;

describe.each(DIALECTS)("%s", (dialect, open, unavailable) => {
	describe.skipIf(unavailable() !== null)(
		"same-key claims racing a key that is released straight away",
		() => {
			let store: Store;

			beforeAll(async () => {
				store = await open();
			}, 240_000);

			afterAll(async () => {
				await store?.teardown();
			}, 60_000);

			test("every claim is acquired or answers IDEMPOTENCY_IN_PROGRESS", async () => {
				const { adapter, internalAdapter } = store;
				const outcomes = new Set<string>();

				for (let round = 0; round < ROUNDS; round += 1) {
					const results = await Promise.allSettled(
						Array.from({ length: REQUESTS }, () =>
							runWithTransaction(adapter, async () => {
								const claim = await claimIdempotencyRecord(
									{ internalAdapter },
									{
										scope: "customer_balance_transaction.create",
										key: `race-${dialect}-${round}`,
										requestHash: "same-body",
									},
								);
								if (claim.kind !== "acquired") return claim.kind;
								await internalAdapter.deleteIdempotencyRecordIfCurrent(
									claim.recordId,
									new Date(claim.lockToken),
								);
								return "released";
							}),
						),
					);
					for (const result of results) {
						if (result.status === "fulfilled") outcomes.add(result.value);
						else if (result.reason instanceof IdempotencyInProgressError) {
							outcomes.add("IDEMPOTENCY_IN_PROGRESS");
						} else {
							outcomes.add(describeFailure(result.reason));
						}
					}
				}

				expect(
					[...outcomes].filter(
						(outcome) =>
							outcome !== "released" && outcome !== "IDEMPOTENCY_IN_PROGRESS",
					),
				).toEqual([]);
			}, 240_000);
		},
	);
});
