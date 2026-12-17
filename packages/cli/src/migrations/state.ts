import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../commands/database";
import { CliError } from "../core/errors";
import { plain } from "../core/redact";
import { MIGRATIONS_TABLE } from "./run-steps";
import { tableExists } from "./tables";

export const MIGRATION_STATE_TABLE = "senly_migration_state";

const CREATE_STATE_TABLE: Record<SqlDialect, string> = {
	postgres: `create table if not exists ${MIGRATION_STATE_TABLE} (id smallint primary key, migrating_since timestamp(6) with time zone not null, target varchar(64))`,
	mysql: `create table if not exists ${MIGRATION_STATE_TABLE} (id smallint not null primary key, migrating_since datetime(6) not null, target varchar(64) character set ascii collate ascii_bin)`,
};

const SET_MIGRATING: Record<SqlDialect, string> = {
	postgres: `insert into ${MIGRATION_STATE_TABLE} (id, migrating_since, target) values (1, now(), $1) on conflict (id) do update set target = excluded.target`,
	mysql: `insert into ${MIGRATION_STATE_TABLE} (id, migrating_since, target) values (1, utc_timestamp(6), ?) on duplicate key update target = ?`,
};

const MIGRATING_SINCE: Record<SqlDialect, string> = {
	postgres: `to_char(migrating_since at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
	mysql: `concat(date_format(migrating_since, '%Y-%m-%dT%H:%i:%s.'), left(date_format(migrating_since, '%f'), 3), 'Z')`,
};

export interface MigratingRow {
	since: string;
	target: string | null;
}

export interface StoredMigrationState {
	recorded: string[];
	version: string | null;
	migrating: MigratingRow | null;
}

export const setMigrating = async (
	query: QueryFn,
	dialect: SqlDialect,
	target: string | null,
): Promise<void> => {
	await query(CREATE_STATE_TABLE[dialect]);
	await query(
		SET_MIGRATING[dialect],
		dialect === "postgres" ? [target] : [target, target],
	);
};

export const clearMigrating = async (query: QueryFn): Promise<void> => {
	await query(`delete from ${MIGRATION_STATE_TABLE}`);
};

export const readMigrationState = async (
	query: QueryFn,
	dialect: SqlDialect,
): Promise<StoredMigrationState> => {
	const recorded = (await tableExists(query, dialect, MIGRATIONS_TABLE))
		? (await query(`select id from ${MIGRATIONS_TABLE}`)).rows
				.map((row) => String(row.id))
				.toSorted()
		: [];
	const row = (await tableExists(query, dialect, MIGRATION_STATE_TABLE))
		? (
				await query(
					`select ${MIGRATING_SINCE[dialect]} as since, target from ${MIGRATION_STATE_TABLE}`,
				)
			).rows[0]
		: undefined;
	return {
		recorded,
		version: recorded.at(-1) ?? null,
		migrating:
			row === undefined
				? null
				: {
						since: String(row.since),
						target:
							row.target === null || row.target === undefined
								? null
								: String(row.target),
					},
	};
};

export interface MigratingRun {
	target: string | null;
	changed(): boolean;
}

export const withMigratingRow = async <T>(
	dialect: SqlDialect,
	query: QueryFn,
	run: MigratingRun,
	rerun: string,
	body: () => Promise<T>,
): Promise<T> => {
	const leftByEarlierRun =
		(await readMigrationState(query, dialect)).migrating !== null;
	await setMigrating(query, dialect, run.target);
	let result: T;
	try {
		result = await body();
	} catch (error) {
		if (!run.changed() && !leftByEarlierRun) {
			await clearMigrating(query).catch(() => undefined);
		}
		throw error;
	}
	try {
		await clearMigrating(query);
	} catch (error) {
		throw new CliError({
			reason: "migration_failed",
			message: `Couldn't clear the migrating row in ${MIGRATION_STATE_TABLE}.`,
			rows: [
				[
					"Cause",
					plain(error instanceof Error ? error.message : String(error)),
				],
				[
					"State",
					"Every change is saved. Senly refuses to start until the row is cleared.",
				],
			],
			fix: { text: "Fix the error above, then run:", command: rerun },
		});
	}
	return result;
};
