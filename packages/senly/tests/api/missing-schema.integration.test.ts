import { Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { errorResponse } from "@/core/api/error-response";
import { toCallError } from "@/core/api/index";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason as mysqlUnavailableReason } from "@/test-support/mysql-harness";
import { integrationUnavailableReason as pgUnavailableReason } from "@/test-support/pg-harness";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const MIGRATE = "npx @senly/cli migrate";

const thrownBy = async (run: () => Promise<object | null>): Promise<Error> => {
	try {
		await run();
	} catch (error) {
		if (error instanceof Error) return error;
		throw error;
	}
	throw new Error("expected the query to fail");
};

const expectMigrateAnswer = (thrown: Error) => {
	const response = errorResponse(thrown, "req_missing_schema");
	expect(response.status).toBe(503);
	expect(response.body.error.code).toBe("SCHEMA_NOT_MIGRATED");
	expect(response.body.error.message).toContain(MIGRATE);
	expect(response.unexpected).toBeInstanceOf(Error);

	expect(toCallError(thrown)).toMatchObject({
		errorCode: "SCHEMA_NOT_MIGRATED",
		statusCode: 503,
	});
};

describe
	.skipIf((pgUnavailableReason() ?? mysqlUnavailableReason()) !== null)
	.each(MIGRATED_ENGINES)(
	"a database senly migrate never finished on %s",
	(engine) => {
		let db: MigratedDatabase;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout([]));
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		test("a missing column answers with the migrate command", async () => {
			await db.query("alter table customers drop column time_zone");

			expectMigrateAnswer(
				await thrownBy(() =>
					db.internal.findCustomerById(`cus_${crypto.randomUUID()}`),
				),
			);
		});

		test("a missing table answers with the migrate command", async () => {
			await db.withConnection(async (query) => {
				if (db.dialect === "mysql") {
					await query("set foreign_key_checks = 0");
					await query("drop table customers");
					await query("set foreign_key_checks = 1");
				} else {
					await query("drop table customers cascade");
				}
			});

			expectMigrateAnswer(
				await thrownBy(() =>
					db.internal.findCustomerById(`cus_${crypto.randomUUID()}`),
				),
			);
		});
	},
);

describe("database errors that are not a missing table or column", () => {
	test.each([
		["PostgreSQL unique violation", { code: "23505" }],
		["PostgreSQL syntax error", { code: "42601" }],
		["MySQL unknown database", { code: "ER_BAD_DB_ERROR", errno: 1049 }],
	])("%s keeps its own answer", (_name, fields) => {
		const thrown = Object.assign(new Error("driver error"), fields);
		expect(errorResponse(thrown, "req_other").body.error.code).not.toBe(
			"SCHEMA_NOT_MIGRATED",
		);
	});
});

describe.skipIf(testClockUnavailable() !== null)(
	"an API request against a database missing a table (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		test("POST /prices answers 503 SCHEMA_NOT_MIGRATED naming the migrate command", async () => {
			const product = await app.request<{ id: string }>("POST", "/products", {
				name: "Field notebook",
				type: Product.SERVICE,
			});
			expect(product.status, JSON.stringify(product.json)).toBe(201);

			await app.database.pool.query("drop table prices cascade");

			const answer = await app.request<{
				error: { code: string; message: string };
			}>("POST", "/prices", {
				product_id: product.json.id,
				unit_amount: 150_000,
				currency: "KES",
			});

			expect(answer.status, JSON.stringify(answer.json)).toBe(503);
			expect(answer.json.error.code).toBe("SCHEMA_NOT_MIGRATED");
			expect(answer.json.error.message).toContain(MIGRATE);
		}, 60_000);
	},
);
