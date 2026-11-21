import {
	ApiError,
	SchemaMigratingError,
	SchemaVersionMismatchError,
} from "@senly/errors";

import type { SqlReader } from "@/core/db/adapters/get-adapter";
import { SENLY_SCHEMA_VERSION } from "@/core/db/schema";

export const SCHEMA_CHECK_INTERVAL_MS = 20_000;

const MIGRATIONS_TABLE = "senly_migrations";
const MIGRATION_STATE_TABLE = "senly_migration_state";

const CURRENT_SCHEMA: Record<SqlReader["dialect"], string> = {
	postgres: "current_schema()",
	mysql: "database()",
};

export class SchemaTableMissingError extends ApiError {
	readonly table: string;

	constructor(table: string) {
		super(
			`The database has no ${table} table, which this build needs. Run senly migrate with this build; Senly finishes starting once the table exists.`,
			"SCHEMA_VERSION_MISMATCH",
			503,
			{ table },
		);
		this.name = "SchemaTableMissingError";
		this.table = table;
	}
}

export const hasTable = async (
	reader: SqlReader,
	table: string,
): Promise<boolean> =>
	(
		await reader.rows(
			`select table_name as name from information_schema.tables where table_schema = ${CURRENT_SCHEMA[reader.dialect]} and table_name = '${table}'`,
		)
	).length > 0;

const MIGRATING_SINCE: Record<SqlReader["dialect"], string> = {
	postgres: `to_char(migrating_since at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
	mysql: `concat(date_format(migrating_since, '%Y-%m-%dT%H:%i:%s.'), left(date_format(migrating_since, '%f'), 3), 'Z')`,
};

const readStoredVersion = async (reader: SqlReader): Promise<string | null> => {
	const [row] = await reader.rows(
		`select max(id) as version from ${MIGRATIONS_TABLE}`,
	);
	return row?.version === null || row?.version === undefined
		? null
		: String(row.version);
};

export const refuseUnservableSchema = async (
	reader: SqlReader,
): Promise<void> => {
	const tables = new Set(
		(
			await reader.rows(
				`select table_name as name from information_schema.tables where table_schema = ${CURRENT_SCHEMA[reader.dialect]} and table_name in ('${MIGRATIONS_TABLE}', '${MIGRATION_STATE_TABLE}')`,
			)
		).map((row) => String(row.name)),
	);
	if (tables.has(MIGRATION_STATE_TABLE)) {
		const [row] = await reader.rows(
			`select ${MIGRATING_SINCE[reader.dialect]} as since, target from ${MIGRATION_STATE_TABLE}`,
		);
		if (row) {
			throw new SchemaMigratingError({
				since: String(row.since),
				target:
					row.target === null || row.target === undefined
						? null
						: String(row.target),
			});
		}
	}
	const stored = tables.has(MIGRATIONS_TABLE)
		? await readStoredVersion(reader)
		: null;
	if (stored !== SENLY_SCHEMA_VERSION) {
		throw new SchemaVersionMismatchError({
			stored,
			expected: SENLY_SCHEMA_VERSION,
		});
	}
};

export const watchSchemaVersion = (
	reader: SqlReader,
	onMismatch: (error: SchemaVersionMismatchError) => void,
): (() => void) => {
	let reading = false;
	const timer = setInterval(() => {
		if (reading) return;
		reading = true;
		readStoredVersion(reader)
			.then(
				(stored) => {
					if (stored === SENLY_SCHEMA_VERSION) return;
					clearInterval(timer);
					onMismatch(
						new SchemaVersionMismatchError({
							stored,
							expected: SENLY_SCHEMA_VERSION,
						}),
					);
				},
				() => undefined,
			)
			.finally(() => {
				reading = false;
			});
	}, SCHEMA_CHECK_INTERVAL_MS);
	timer.unref?.();
	return () => clearInterval(timer);
};
