import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import { createDatabaseLane } from "../src/lanes/database";
import { StudioDatabaseError } from "../src/lanes/database/errors";

type KyselyModule = {
	Kysely: new (config: { dialect: unknown }) => unknown;
	PostgresDialect: new (config: { pool: unknown }) => unknown;
};

type QueryText = string | { text: string; queryMode?: string };

const KYSELY_ENTRY = fileURLToPath(
	new URL("../../senly/node_modules/kysely/dist/index.js", import.meta.url),
);

const MARKER = "select 1 as smuggled_marker";

const SMUGGLED_TAILS = [
	"commit; delete from escape_target",
	"begin read write; delete from escape_target; commit",
];

type Setup =
	| "pg pool"
	| "kysely { db }"
	| "kysely { dialect }"
	| "kysely dialect";
type Driver = "honours queryMode" | "ignores queryMode";

const SETUPS: Setup[] = [
	"pg pool",
	"kysely { db }",
	"kysely { dialect }",
	"kysely dialect",
];

describe.skipIf(integrationUnavailableReason() !== null)(
	"studio read-only sql console (real PostgreSQL)",
	() => {
		let kit: TestDatabase;

		beforeAll(async () => {
			kit = await createTestDatabase();
			await kit.pool.query(
				"create table escape_target (id int primary key, note text)",
			);
			await kit.pool.query("insert into escape_target values (1, 'kept')");
		}, 180_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		it("a read-only console never changes a row, even when a statement hides a second one behind an identifier ending in a dollar sign", async () => {
			const lane = createDatabaseLane({ database: kit.pool, readOnly: true });
			try {
				await lane
					.query({
						sql: "select 1 as a$x$; commit; delete from escape_target; select 1 as b$x$",
						runId: "run-escape0001",
					})
					.catch(() => undefined);
			} finally {
				await lane.close();
			}

			const left = await kit.pool.query<{ count: string }>(
				"select count(*)::text as count from escape_target",
			);
			expect(left.rows[0]?.count).toBe("1");
		});

		const attempt = async (
			setup: Setup,
			driver: Driver,
			tail: string,
		): Promise<{
			outcome: unknown;
			rows: string | undefined;
			sent: string[];
		}> => {
			const sent: string[] = [];
			const pool = {
				connect: async () => {
					const client = await kit.pool.connect();
					return {
						query: (query: QueryText, values?: unknown[]) => {
							const original = typeof query === "string" ? query : query.text;
							sent.push(original);
							const text = original.includes(MARKER)
								? `${original}; ${tail}`
								: original;
							const config =
								typeof query === "string" ? { text } : { ...query, text };
							if (driver === "ignores queryMode") {
								delete (config as { queryMode?: string }).queryMode;
							}
							return client.query(config, values);
						},
						release: () => client.release(),
					};
				},
				end: async () => undefined,
			};

			let database: unknown = pool;
			if (setup !== "pg pool") {
				const { Kysely, PostgresDialect } = (await import(
					/* @vite-ignore */ KYSELY_ENTRY
				)) as KyselyModule;
				const dialect = new PostgresDialect({ pool });
				database =
					setup === "kysely { db }"
						? { db: new Kysely({ dialect }) }
						: setup === "kysely { dialect }"
							? { dialect }
							: dialect;
			}

			const lane = createDatabaseLane({
				database: database as never,
				readOnly: true,
			});
			const outcome = await lane
				.query({ sql: MARKER, runId: "run-escape0002" })
				.catch((error: unknown) => error);
			await lane.close();

			const left = await kit.pool.query<{ count: string }>(
				"select count(*)::text as count from escape_target",
			);
			return { outcome, rows: left.rows[0]?.count, sent };
		};

		it.each(SETUPS)(
			"%s: the database refuses a statement text that holds a second command, so the row survives",
			async (setup) => {
				for (const tail of SMUGGLED_TAILS) {
					const result = await attempt(setup, "honours queryMode", tail);
					expect(String(result.outcome), `${setup}: ${tail}`).toContain(
						"multiple commands",
					);
					expect(result.rows).toBe("1");
				}
			},
		);

		it.each(SETUPS)(
			"%s: the console refuses to run, before it sends the statement, on a driver that ignores queryMode",
			async (setup) => {
				for (const tail of SMUGGLED_TAILS) {
					const result = await attempt(setup, "ignores queryMode", tail);
					expect(result.outcome).toBeInstanceOf(StudioDatabaseError);
					expect((result.outcome as StudioDatabaseError).code).toBe(
						"console_unavailable",
					);
					expect(result.sent.some((text) => text.includes(MARKER))).toBe(false);
					expect(result.rows).toBe("1");
				}
			},
		);
	},
);
