import type { QueryFn } from "@senly/schema/engine";
import { describe, expect, it } from "vitest";

import { withMigrationLock } from "../../src/commands/migration-lock";
import { CliError } from "../../src/core/errors";

const recorder =
	(locked: boolean | number | string | null, log: string[]): QueryFn =>
	async (sql) => {
		log.push(sql);
		return sql.includes("try_advisory") || sql.includes("get_lock")
			? { rows: [{ locked }] }
			: { rows: [] };
	};

const capture = async (promise: Promise<unknown>): Promise<CliError> => {
	try {
		await promise;
	} catch (error) {
		if (error instanceof CliError) return error;
		throw error;
	}
	throw new Error("expected a CliError");
};

describe("withMigrationLock", () => {
	it.each([
		["postgres", true, "pg_try_advisory_lock", "pg_advisory_unlock"],
		["mysql", 1, "get_lock", "release_lock"],
	] as const)(
		"takes the %s lock before the work and releases it after",
		async (dialect, locked, acquire, release) => {
			const log: string[] = [];
			const query = recorder(locked, log);
			const result = await withMigrationLock(
				dialect,
				query,
				"rerun",
				async () => {
					log.push("work");
					return "done";
				},
			);
			expect(result).toBe("done");
			expect(log).toHaveLength(3);
			expect(log[0]).toContain(acquire);
			expect(log[1]).toBe("work");
			expect(log[2]).toContain(release);
		},
	);

	it("releases the lock when the work fails and rethrows the failure", async () => {
		const log: string[] = [];
		const failure = new Error("create table broke");
		await expect(
			withMigrationLock("postgres", recorder(true, log), "rerun", async () => {
				throw failure;
			}),
		).rejects.toBe(failure);
		expect(log.at(-1)).toContain("pg_advisory_unlock");
	});

	it.each([
		["postgres", false],
		["mysql", 0],
		["mysql", null],
	] as const)(
		"stops with the running-migration message when the %s lock is held (%s)",
		async (dialect, locked) => {
			const log: string[] = [];
			let worked = false;
			const error = await capture(
				withMigrationLock(
					dialect,
					recorder(locked, log),
					"npx @senly/cli migrate",
					async () => {
						worked = true;
					},
				),
			);
			expect(error.reason).toBe("migration_running");
			expect(error.message).toBe(
				"Can't migrate. Another migration is running.",
			);
			expect(error.exit).toBe(1);
			expect(error.fix?.command).toBe("npx @senly/cli migrate");
			expect(worked).toBe(false);
			expect(log).toHaveLength(1);
		},
	);

	it("reports a lock query that fails as an unreachable database", async () => {
		const error = await capture(
			withMigrationLock(
				"postgres",
				async () => {
					throw new Error("connection refused");
				},
				"rerun",
				async () => undefined,
			),
		);
		expect(error.reason).toBe("database_unreachable");
		expect(error.rows).toEqual([["Cause", "connection refused"]]);
	});
});
