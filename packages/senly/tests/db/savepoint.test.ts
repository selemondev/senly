import { describe, expect, test } from "vitest";

import { createSavepointRunner } from "@/core/db/adapters/savepoint";

describe("savepoint runner", () => {
	test("rethrows the callback's error when the rollback to the savepoint also fails", async () => {
		const statements: string[] = [];
		const deadlock = Object.assign(new Error("Deadlock found"), {
			errno: 1213,
		});
		const runInSavepoint = createSavepointRunner(async (statement) => {
			statements.push(statement.replace(/senly_sp_\d+/, "sp"));
			if (statement.startsWith("rollback")) {
				throw new Error("SAVEPOINT senly_sp does not exist");
			}
		});

		await expect(
			runInSavepoint(async () => {
				throw deadlock;
			}),
		).rejects.toBe(deadlock);
		expect(statements).toEqual(["savepoint sp", "rollback to savepoint sp"]);
	});

	test("rolls back to the savepoint and rethrows the callback's error", async () => {
		const statements: string[] = [];
		const conflict = new Error("duplicate key");
		const runInSavepoint = createSavepointRunner(async (statement) => {
			statements.push(statement.replace(/senly_sp_\d+/, "sp"));
		});

		await expect(
			runInSavepoint(async () => {
				throw conflict;
			}),
		).rejects.toBe(conflict);
		expect(statements).toEqual(["savepoint sp", "rollback to savepoint sp"]);
	});

	test("releases the savepoint and returns the callback's result", async () => {
		const statements: string[] = [];
		const runInSavepoint = createSavepointRunner(async (statement) => {
			statements.push(statement.replace(/senly_sp_\d+/, "sp"));
		});

		await expect(runInSavepoint(async () => "row")).resolves.toBe("row");
		expect(statements).toEqual(["savepoint sp", "release savepoint sp"]);
	});
});
