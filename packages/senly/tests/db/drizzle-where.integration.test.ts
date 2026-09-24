/**
 * The drizzle adapter composes a mixed where list as `(AND…) AND (OR…)`.
 *
 * Runs against a real Postgres through the harness's drizzle adapter. Each
 * seeded customer matches only one of the two groups, except one that
 * matches both, so a query that loses either group returns the wrong rows.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Where } from "@/core/types/db/adapter";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const describeIntegration = integrationUnavailableReason()
	? describe.skip
	: describe;

const BOTH = "00000000-0000-4000-8000-000000000001";
const AND_ONLY = "00000000-0000-4000-8000-000000000002";
const OR_ONLY = "00000000-0000-4000-8000-000000000003";

// Not deleted, and named Ada or holding an example.org address.
const mixed: Where[] = [
	{ field: "deleted", value: false },
	{ field: "first_name", value: "Ada", operator: "contains", connector: "OR" },
	{
		field: "email",
		value: "example.org",
		operator: "contains",
		connector: "OR",
	},
];

describeIntegration("drizzle adapter mixed AND/OR where", () => {
	let database: TestDatabase;

	beforeAll(async () => {
		database = await createTestDatabase();
	}, 120_000);

	afterAll(async () => {
		await database?.teardown();
	}, 120_000);

	beforeEach(async () => {
		await database.reset();
		const customers = [
			[BOTH, "Ada", "ada@example.com", false],
			[AND_ONLY, "Bob", "bob@example.com", false],
			[OR_ONLY, "Ada", "ada.gone@example.com", true],
		] as const;
		for (const [id, name, email, deleted] of customers) {
			await database.pool.query(
				`insert into customers (id, first_name, email, deleted, updated_at)
				 values ($1, $2, $3, $4, now())`,
				[id, name, email, deleted],
			);
		}
	});

	it("reads only rows that match both groups", async () => {
		const rows = await database.adapter.findMany({
			model: "customers",
			where: mixed,
		});
		expect(rows.map((row) => row.id)).toEqual([BOTH]);
		await expect(
			database.adapter.count({ model: "customers", where: mixed }),
		).resolves.toBe(1);
	}, 30_000);

	it("deletes only rows that match both groups", async () => {
		await expect(
			database.adapter.deleteMany({ model: "customers", where: mixed }),
		).resolves.toBe(1);
		const { rows } = await database.pool.query<{ id: string }>(
			"select id from customers order by id",
		);
		expect(rows.map((row) => row.id)).toEqual([AND_ONLY, OR_ONLY]);
	}, 30_000);
});
