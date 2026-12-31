import { type QueryFn, quoteIdentifier } from "@senly/schema/engine";
import { CURRENCY_REGISTRY_2026_12_27 } from "@senly/shared";

import type { SqlDialect } from "../../commands/database";
import { CliError } from "../../core/errors";
import type { MigrationStep } from "../step";
import { tableExists } from "../tables";

const id = "2026-12-27-02-currency-registry";
const definitions = CURRENCY_REGISTRY_2026_12_27.rows;

const mismatch = (detail: string) =>
	new CliError({
		reason: "migration_blocked",
		message: `Currency integrity check failed. ${detail}`,
		data: { step: id },
	});

const verifyRegistry = async (
	query: QueryFn,
	allowEmpty: boolean,
): Promise<boolean> => {
	const { rows } = await query("select code, exponent, active from currencies");
	if (allowEmpty && rows.length === 0) return false;
	const detail = CURRENCY_REGISTRY_2026_12_27.mismatch(rows);
	if (detail) throw mismatch(detail);
	return true;
};

const checkStoredCodes = async (
	query: QueryFn,
	dialect: SqlDialect,
	schemaTables: ReadonlySet<string>,
	currencyColumns?: ReadonlySet<string>,
): Promise<void> => {
	const enforcement = await query(
		dialect === "postgres"
			? "select current_setting('session_replication_role') <> 'replica' as enabled"
			: "select @@session.foreign_key_checks as enabled",
	);
	if (!Number(enforcement.rows[0]?.enabled))
		throw mismatch("Enable foreign key checks on the migration connection.");
	const schema = dialect === "postgres" ? "current_schema()" : "database()";
	const { rows } = await query(
		`select table_name as tbl, column_name as col from information_schema.columns
		 where table_schema = ${schema}`,
	);
	const scans = rows.flatMap((row) => {
		const tbl = String(row.tbl);
		if (!schemaTables.has(tbl)) return [];
		const col = String(row.col);
		if (
			currencyColumns
				? !currencyColumns.has(`${tbl}.${col}`)
				: col !== "currency" && col !== "settled_currency"
		)
			return [];
		const table = quoteIdentifier(dialect, tbl);
		const column = quoteIdentifier(dialect, col);
		const code =
			dialect === "postgres"
				? `${column}::text collate "C"`
				: `convert(${column} using utf8mb4) collate utf8mb4_0900_bin`;
		return [
			`select distinct '${tbl}.${col}' as location, ${code} as code from ${table} where ${column} is not null`,
		];
	});
	if (scans.length === 0) return;
	const codes = await query(scans.join(" union all "));
	const invalid = codes.rows.filter(
		({ code }) => !CURRENCY_REGISTRY_2026_12_27.has(String(code)),
	);
	if (invalid.length > 0)
		throw mismatch(
			`Found ${invalid.length} unknown currency entries including ${invalid
				.slice(0, 20)
				.map(({ location, code }) => `${location} (${code})`)
				.join(", ")}. Reconcile the affected records before migrating.`,
		);
};

export const currencyRegistry: MigrationStep = {
	id,
	position: "after_diff",
	tables: ["currencies"],
	statements: () => [],
	preflight: ({ dialect, schemaTables, currencyColumns, recorded }) => ({
		async done(query) {
			await checkStoredCodes(query, dialect, schemaTables, currencyColumns);
			if (!(await tableExists(query, dialect, "currencies"))) {
				if (recorded) throw mismatch("The currencies table is missing.");
				return true;
			}
			return verifyRegistry(query, !recorded);
		},
		async run(query) {
			const values = definitions.map((_, i) =>
				dialect === "postgres"
					? `($${3 * i + 1}, $${3 * i + 2}, $${3 * i + 3})`
					: "(?, ?, ?)",
			);
			await query(
				`insert into currencies (code, exponent, active) values ${values.join(", ")}`,
				definitions.flatMap(({ code, exponent, active }) => [
					code,
					exponent,
					active,
				]),
			);
			await verifyRegistry(query, false);
		},
	}),
	isApplied: (query) => verifyRegistry(query, false),
};
