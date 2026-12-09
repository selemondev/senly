import type { QueryFn } from "@senly/schema/engine";

import { CliError } from "../core/errors";
import { plain } from "../core/redact";
import { cli } from "../core/runner";
import type { SqlDialect } from "./database";

const POSTGRES_KEY = "7260581940251";

const MYSQL_NAME = "senly_migrate";

const STATEMENTS: Record<SqlDialect, { acquire: string; release: string }> = {
	postgres: {
		acquire: `select pg_try_advisory_lock(${POSTGRES_KEY}) as locked`,
		release: `select pg_advisory_unlock(${POSTGRES_KEY}) as released`,
	},
	mysql: {
		acquire: `select get_lock('${MYSQL_NAME}', 0) as locked`,
		release: `select release_lock('${MYSQL_NAME}') as released`,
	},
};

const isTaken = (value: unknown): value is true | 1 | "1" | "t" =>
	value === true || value === 1 || value === "1" || value === "t";

export const withMigrationLock = async <T>(
	dialect: SqlDialect,
	query: QueryFn,
	rerun: string,
	fn: () => Promise<T>,
): Promise<T> => {
	const statements = STATEMENTS[dialect];
	let result: Awaited<ReturnType<QueryFn>>;
	try {
		result = await query(statements.acquire);
	} catch (error) {
		throw new CliError({
			reason: "database_unreachable",
			message: "Couldn't lock the database for the migration.",
			rows: [
				[
					"Cause",
					plain(error instanceof Error ? error.message : String(error)),
				],
			],
			fix: { text: "Check the setup with:", command: cli("doctor") },
		});
	}
	if (!isTaken(result.rows[0]?.locked)) {
		throw new CliError({
			reason: "migration_running",
			message: "Can't migrate. Another migration is running.",
			rows: [["State", "Nothing was changed."]],
			fix: {
				text: "Wait for the other run to finish, then run:",
				command: rerun,
			},
		});
	}
	try {
		return await fn();
	} finally {
		await query(statements.release).catch(() => undefined);
	}
};
