import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import { createDatabaseLane } from "../src/lanes/database";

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
	},
);
