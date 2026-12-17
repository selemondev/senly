import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { Pool, type QueryResultRow } from "pg";

import { POSTGRES_URL } from "./containers";

const CLI_PATH = fileURLToPath(
	new URL("../../../packages/cli/src/cli.ts", import.meta.url),
);
const CONFIG_PATH = fileURLToPath(new URL("./senly.ts", import.meta.url));
const FIXTURE_DIR = fileURLToPath(new URL("..", import.meta.url));

export const pool = new Pool({
	connectionString: process.env.DATABASE_URL ?? POSTGRES_URL,
	max: 10,
});

export interface Queryable {
	query<Row extends QueryResultRow = QueryResultRow>(
		text: string,
		values?: unknown[],
	): Promise<{ rows: Row[] }>;
}

interface MigrateReport {
	migration: { applied: number; steps: string[] };
	outcome: "applied" | "unchanged";
}

export const migrateDatabase = (): void => {
	const result = spawnSync(
		process.execPath,
		[
			CLI_PATH,
			"migrate",
			"--config",
			CONFIG_PATH,
			"--runtime",
			"bun",
			"--json",
		],
		{
			cwd: FIXTURE_DIR,
			env: { ...process.env, NODE_ENV: "development" },
			encoding: "utf8",
			maxBuffer: 64 * 1024 * 1024,
		},
	);
	if (result.error !== undefined) throw result.error;
	process.stderr.write(result.stderr);
	if (result.status !== 0) {
		throw new Error(
			`senly migrate exited with ${result.status ?? result.signal}`,
		);
	}
	const report: MigrateReport = JSON.parse(result.stdout);
	console.log(
		report.outcome === "unchanged"
			? "senly migrate: database is up to date"
			: `senly migrate: applied ${report.migration.applied} changes, ran ${report.migration.steps.length} steps`,
	);
};
