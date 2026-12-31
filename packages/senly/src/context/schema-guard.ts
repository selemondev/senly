import {
	ApiError,
	SchemaMigratingError,
	SchemaVersionMismatchError,
	SenlyError,
} from "@senly/errors";
import { CURRENCY_REGISTRY } from "@senly/shared";
import * as z from "zod";

import type { SqlReader } from "@/core/db/adapters/get-adapter";
import { DECIMAL_GUIDANCE } from "@/core/db/runtime/decimal";
import {
	SENLY_RETIRED_SCHEMA_VERSIONS,
	SENLY_SCHEMA_VERSION,
	senlySchema,
} from "@/core/db/schema";

export const SCHEMA_CHECK_INTERVAL_MS = 20_000;

const MIGRATIONS_TABLE = "senly_migrations";
const MIGRATION_STATE_TABLE = "senly_migration_state";

const CURRENT_SCHEMA: Record<SqlReader["dialect"], string> = {
	postgres: "current_schema()",
	mysql: "database()",
};

export class SchemaIncompleteError extends ApiError {
	readonly missing: readonly string[];

	constructor(missing: readonly string[]) {
		super(
			`The database is missing ${missing.join(", ")}, which this build needs. Run senly migrate with this build; Senly finishes starting once the database has them.`,
			"SCHEMA_VERSION_MISMATCH",
			503,
			{ missing },
		);
		this.name = "SchemaIncompleteError";
		this.missing = missing;
	}
}

const missingFromSchema = async (reader: SqlReader): Promise<string[]> => {
	const names = senlySchema.tables.map((table) => `'${table.name}'`).join(", ");
	const present = new Set(
		(
			await reader.rows(
				`select table_name as t, column_name as c from information_schema.columns where table_schema = ${CURRENT_SCHEMA[reader.dialect]} and table_name in (${names})`,
			)
		).flatMap((row) => [String(row.t), `${String(row.t)}.${String(row.c)}`]),
	);
	return senlySchema.tables.flatMap((table) =>
		present.has(table.name)
			? Object.values(table.columns)
					.map((column) => `${table.name}.${column.name}`)
					.filter((column) => !present.has(column))
					.map((column) => `column ${column}`)
			: [`table ${table.name}`],
	);
};

const MIGRATING_SINCE: Record<SqlReader["dialect"], string> = {
	postgres: `to_char(migrating_since at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
	mysql: `concat(date_format(migrating_since, '%Y-%m-%dT%H:%i:%s.'), left(date_format(migrating_since, '%f'), 3), 'Z')`,
};

const presentTables = async (reader: SqlReader): Promise<Set<string>> =>
	new Set(
		(
			await reader.rows(
				`select table_name as name from information_schema.tables where table_schema = ${CURRENT_SCHEMA[reader.dialect]} and table_name in ('${MIGRATIONS_TABLE}', '${MIGRATION_STATE_TABLE}')`,
			)
		).map((row) => String(row.name)),
	);

const readStoredVersion = async (
	reader: SqlReader,
	tables: ReadonlySet<string>,
): Promise<string | null> => {
	if (!tables.has(MIGRATIONS_TABLE)) return null;
	const [row] = await reader.rows(
		`select max(id) as version from ${MIGRATIONS_TABLE}`,
	);
	return row?.version === null || row?.version === undefined
		? null
		: String(row.version);
};

const servesVersion = (stored: string | null): boolean =>
	stored === SENLY_SCHEMA_VERSION ||
	(SENLY_SCHEMA_VERSION === null &&
		stored !== null &&
		SENLY_RETIRED_SCHEMA_VERSIONS.includes(stored));

export const refuseUnservableSchema = async (
	reader: SqlReader,
): Promise<void> => {
	const tables = await presentTables(reader);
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
	const stored = await readStoredVersion(reader, tables);
	if (!servesVersion(stored)) {
		throw new SchemaVersionMismatchError({
			stored,
			expected: SENLY_SCHEMA_VERSION,
		});
	}
	const missing = await missingFromSchema(reader);
	if (missing.length > 0) throw new SchemaIncompleteError(missing);
	const definitions = await reader.rows(
		"select code, exponent, active from currencies",
	);
	const mismatch = CURRENCY_REGISTRY.mismatch(definitions);
	if (mismatch)
		throw new SenlyError(
			`Currency registry mismatch. ${mismatch} Verify the database before starting Senly.`,
		);
};

export const DECIMAL_PROBE = "12345678901234567890123456789012345678";

const DECIMAL_PROBE_SQL: Record<SqlReader["dialect"], string> = {
	postgres: `select cast(${DECIMAL_PROBE} as numeric(38, 0)) as value`,
	mysql: `select cast(${DECIMAL_PROBE} as decimal(38,0)) as value`,
};

const readBackSchema = z.union([
	z.string().transform((value) => `the string "${value}"`),
	z.bigint().transform((value) => `the bigint ${value}`),
	z.number().transform((value) => `the number ${value}`),
	z.null().transform(() => "null"),
	z.undefined().transform(() => "no value"),
]);

export class LossyDecimalError extends SenlyError {
	readonly readBack: string;

	constructor(readBack: string) {
		super(
			`The database pool read the 38-digit value ${DECIMAL_PROBE} back as ${readBack}; ${DECIMAL_GUIDANCE}`,
		);
		this.name = "LossyDecimalError";
		this.readBack = readBack;
	}
}

export const refuseLossyDecimals = async (reader: SqlReader): Promise<void> => {
	const [row] = await reader.rows(DECIMAL_PROBE_SQL[reader.dialect]);
	if (row?.value === DECIMAL_PROBE) return;
	const readBack = readBackSchema.safeParse(row?.value);
	throw new LossyDecimalError(
		readBack.success ? readBack.data : "a value of another type",
	);
};

export const watchSchemaVersion = (
	reader: SqlReader,
	onMismatch: (error: SchemaVersionMismatchError) => void,
): (() => void) => {
	let reading = false;
	const timer = setInterval(() => {
		if (reading) return;
		reading = true;
		presentTables(reader)
			.then((tables) => readStoredVersion(reader, tables))
			.then(
				(stored) => {
					if (servesVersion(stored)) return;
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
