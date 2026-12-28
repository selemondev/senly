import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { expect } from "vitest";

import type { Database } from "../../../cli/src/commands/database";
import { runChecks } from "../../../cli/src/commands/doctor";
import type { TestDatabase } from "./pg-harness";

export const runDoctorReceiptsCheck = async (
	kit: TestDatabase,
	referenceNow: Date,
) => {
	const dir = await mkdtemp(join(tmpdir(), "senly-doctor-receipts-"));
	const schemaModule = resolve(
		import.meta.dirname,
		"../../src/db/schema/index.ts",
	);
	try {
		await writeFile(
			join(dir, "billing.ts"),
			`import { senlySchema } from ${JSON.stringify(schemaModule)};\nexport const billing = { $schema: senlySchema, options: { database: {} } };\n`,
		);
		const db: Database = {
			dialect: "postgres",
			query: async (sql, params) => {
				const result = await kit.pool.query(
					sql,
					params ? [...params] : undefined,
				);
				return { rows: result.rows };
			},
			withConnection: async (fn) =>
				fn(async (sql, params) => {
					const result = await kit.pool.query(
						sql,
						params ? [...params] : undefined,
					);
					return { rows: result.rows };
				}),
			close: async () => {},
		};
		const checks = await runChecks({
			cwd: dir,
			config: join(dir, "billing.ts"),
			deps: {
				openDatabase: async () => db,
				now: referenceNow,
			},
		});
		const schemaCheck = checks.find((check) => check.id === "schema");
		expect(schemaCheck?.status, schemaCheck?.message).toBe("pass");
		const receiptsCheck = checks.find((check) => check.id === "receipts");
		if (!receiptsCheck) {
			throw new Error("doctor did not return a receipts check");
		}
		return receiptsCheck;
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
};
