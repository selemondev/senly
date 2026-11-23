import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason as mysqlUnavailableReason } from "@/test-support/mysql-harness";
import { integrationUnavailableReason as pgUnavailableReason } from "@/test-support/pg-harness";

const SKEW_MS = 2_000;

describe
	.skipIf((pgUnavailableReason() ?? mysqlUnavailableReason()) !== null)
	.each(MIGRATED_ENGINES)("DBAdapter.now() on %s", (engine) => {
	let db: MigratedDatabase;

	beforeAll(async () => {
		db = await startMigratedDatabase(engine, schemaWithout([]));
	}, 300_000);

	afterAll(async () => {
		await db?.teardown();
	}, 60_000);

	it("reads the database clock", async () => {
		const before = Date.now();
		const first = await db.adapter.now();
		const second = await db.adapter.now();
		const after = Date.now();

		expect(first).toBeInstanceOf(Date);
		expect(first.getTime()).toBeGreaterThanOrEqual(before - SKEW_MS);
		expect(second.getTime()).toBeLessThanOrEqual(after + SKEW_MS);
		expect(second.getTime()).toBeGreaterThanOrEqual(first.getTime());
	});
});
