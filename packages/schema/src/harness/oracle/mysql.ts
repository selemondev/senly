// `DELIMITER` is handled here, not by preprocessing, because the generator's output is what is under test.
// MySQL has no transactional DDL, so a partial apply really leaves a half-built schema.
import { execFile } from "node:child_process";
import { createPublicKey, type KeyObject } from "node:crypto";
import { promisify } from "node:util";

import type { Connection, RowDataPacket } from "mysql2/promise";
import { createConnection } from "mysql2/promise";

import { mysqlForeignKeyTriggerName } from "@/engine/validators/derived-names";
import type { Container } from "@/harness/oracle/docker";
import { MYSQL_IMAGE, startContainer } from "@/harness/oracle/docker";
import type { Observed } from "@/harness/oracle/observed";
import { canonicalType, sortKeyLists } from "@/harness/oracle/observed";
import type { StatementResult } from "@/harness/oracle/postgres";

const DATABASE = "harness";
const run = promisify(execFile);

export interface MysqlOracle {
	connection: Connection;
	container: Container;
	connectAs(user: string, password: string): Promise<Connection>;
	reset(): Promise<void>;
	teardown(): Promise<void>;
}

export const startMysql = async (): Promise<MysqlOracle> => {
	let serverPublicKey: KeyObject | undefined;
	const connect = async (
		port: number,
		id: string,
		user: string,
		password: string,
	) => {
		if (!serverPublicKey) {
			const { stdout } = await run(
				"docker",
				["exec", id, "cat", "/var/lib/mysql/public_key.pem"],
				{ timeout: 5_000 },
			);
			serverPublicKey = createPublicKey(stdout);
		}
		return createConnection({
			host: "127.0.0.1",
			port,
			user,
			password,
			serverPublicKey,
			database: DATABASE,
			multipleStatements: false,
			connectTimeout: 5_000,
		});
	};
	const container = await startContainer({
		image: MYSQL_IMAGE,
		containerPort: 3306,
		env: {
			MYSQL_ROOT_PASSWORD: "harness",
			MYSQL_DATABASE: DATABASE,
		},
		ready: async (port, id) => {
			const probe = await connect(port, id, "root", "harness");
			try {
				await probe.query("select 1");
			} finally {
				await probe.end().catch(() => {});
			}
		},
	});

	const connectAs = (user: string, password: string) =>
		connect(container.port, container.id, user, password);
	const connection = await connectAs("root", "harness");
	const reset = async (): Promise<void> => {
		await connection.query("set foreign_key_checks = 0");
		const [rows] = await connection.query<
			(RowDataPacket & { table_name: string })[]
		>(
			`select table_name as table_name from information_schema.tables
        where table_schema = ?`,
			[DATABASE],
		);
		for (const row of rows) {
			await connection.query(`drop table if exists \`${row.table_name}\``);
		}
		await connection.query("set foreign_key_checks = 1");
	};
	await reset();

	return {
		get connection() {
			return connection;
		},
		container,
		connectAs,
		reset,
		teardown: async () => {
			await connection.end().catch(() => {});
			container.stop();
		},
	};
};

/** Expands `delimiter $$` regions like the `mysql` client: each trigger body is sent alone, `$$` stripped. */
export const expandMysqlStatements = (
	statements: readonly string[],
): string[] => {
	const out: string[] = [];
	for (const statement of statements) {
		const trimmed = statement.trim();
		if (!trimmed || trimmed.startsWith("--")) continue;
		if (/^delimiter\s/i.test(trimmed)) continue;
		out.push(trimmed.endsWith("$$") ? trimmed.slice(0, -2).trim() : trimmed);
	}
	return out;
};

export const applyMysql = async (
	oracle: MysqlOracle,
	statements: readonly string[],
	limit?: number,
): Promise<{
	applied: number;
	error?: { statement: string; message: string };
}> => {
	const expanded = expandMysqlStatements(statements);
	let applied = 0;
	for (const statement of expanded.slice(0, limit ?? expanded.length)) {
		try {
			await oracle.connection.query(statement);
			applied += 1;
		} catch (error) {
			const rawMessage = error instanceof Error ? error.message : String(error);
			return {
				applied,
				error: {
					statement,
					message: rawMessage.split("\n")[0] ?? "",
				},
			};
		}
	}
	return { applied };
};

export const introspectMysql = async (
	oracle: MysqlOracle,
): Promise<Observed> => {
	const query = async <T extends object>(
		sql: string,
		params: string[] = [],
	): Promise<T[]> => {
		const [rows] = await oracle.connection.query<(RowDataPacket & T)[]>(
			sql,
			params,
		);
		return rows;
	};

	const tables = await query<{ TABLE_NAME: string }>(
		`select TABLE_NAME from information_schema.tables
      where TABLE_SCHEMA = ? and TABLE_TYPE = 'BASE TABLE' order by TABLE_NAME`,
		[DATABASE],
	);

	const columns = await query<{
		TABLE_NAME: string;
		COLUMN_NAME: string;
		COLUMN_TYPE: string;
		IS_NULLABLE: string;
		COLUMN_DEFAULT: string | null;
		COLUMN_KEY: string;
		EXTRA: string;
	}>(
		`select TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE,
            COLUMN_DEFAULT, COLUMN_KEY, EXTRA
       from information_schema.columns
      where TABLE_SCHEMA = ? order by TABLE_NAME, ORDINAL_POSITION`,
		[DATABASE],
	);

	const indexes = await query<{
		TABLE_NAME: string;
		INDEX_NAME: string;
		COLUMN_NAME: string | null;
		NON_UNIQUE: number;
		SEQ_IN_INDEX: number;
	}>(
		`select TABLE_NAME, INDEX_NAME, COLUMN_NAME, NON_UNIQUE, SEQ_IN_INDEX
       from information_schema.statistics
      where TABLE_SCHEMA = ? order by TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`,
		[DATABASE],
	);

	const foreignKeys = await query<{
		TABLE_NAME: string;
		CONSTRAINT_NAME: string;
		COLUMN_NAME: string;
		REFERENCED_TABLE_NAME: string;
		REFERENCED_COLUMN_NAME: string;
		DELETE_RULE: string;
		UPDATE_RULE: string;
	}>(
		`select kcu.TABLE_NAME, kcu.CONSTRAINT_NAME, kcu.COLUMN_NAME,
            kcu.REFERENCED_TABLE_NAME, kcu.REFERENCED_COLUMN_NAME,
            rc.DELETE_RULE, rc.UPDATE_RULE
       from information_schema.key_column_usage kcu
       join information_schema.referential_constraints rc
         on rc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
        and rc.CONSTRAINT_SCHEMA = kcu.CONSTRAINT_SCHEMA
      where kcu.TABLE_SCHEMA = ? and kcu.REFERENCED_TABLE_NAME is not null
      order by kcu.TABLE_NAME, kcu.CONSTRAINT_NAME, kcu.ORDINAL_POSITION`,
		[DATABASE],
	);

	const checks = await query<{
		TABLE_NAME: string;
		CONSTRAINT_NAME: string;
		CHECK_CLAUSE: string;
	}>(
		`select tc.TABLE_NAME, tc.CONSTRAINT_NAME, cc.CHECK_CLAUSE
       from information_schema.table_constraints tc
       join information_schema.check_constraints cc
         on cc.CONSTRAINT_SCHEMA = tc.CONSTRAINT_SCHEMA
        and cc.CONSTRAINT_NAME = tc.CONSTRAINT_NAME
       where tc.TABLE_SCHEMA = ? and tc.CONSTRAINT_TYPE = 'CHECK'`,
		[DATABASE],
	);

	// The DDL FK says NO ACTION, so recover the declared action from the emulation triggers.
	const emulationTriggers = await query<{
		TRIGGER_NAME: string;
		EVENT_OBJECT_TABLE: string;
		ACTION_STATEMENT: string;
	}>(
		`select TRIGGER_NAME, EVENT_OBJECT_TABLE, ACTION_STATEMENT
       from information_schema.triggers
      where TRIGGER_SCHEMA = ? and TRIGGER_NAME like 'senly_fk_%'`,
		[DATABASE],
	);

	const observed: Observed = {};
	for (const row of tables) {
		if (row.TABLE_NAME.startsWith("senly_truncate_")) continue;
		observed[row.TABLE_NAME.toLowerCase()] = {
			name: row.TABLE_NAME,
			columns: [],
			uniques: [],
			foreignKeys: [],
			checks: [],
		};
	}

	for (const row of columns) {
		const table = observed[row.TABLE_NAME.toLowerCase()];
		if (!table) continue;
		table.columns.push({
			name: row.COLUMN_NAME,
			rawType: row.COLUMN_TYPE,
			type: canonicalType(row.COLUMN_TYPE),
			nullable: row.IS_NULLABLE === "YES",
			hasDefault: row.COLUMN_DEFAULT !== null,
			primaryKey: row.COLUMN_KEY === "PRI",
			autoIncrement: row.EXTRA.includes("auto_increment"),
		});
	}
	// MySQL has no UUID type; the generated domain CHECK tells a uuid apart from an authored string(36).
	for (const row of checks) {
		if (
			!row.CONSTRAINT_NAME.startsWith("senly_domain_") ||
			!/regexp_like/i.test(row.CHECK_CLAUSE)
		) {
			continue;
		}
		const table = observed[row.TABLE_NAME.toLowerCase()];
		if (!table) continue;
		for (const column of table.columns) {
			if (
				column.type === "varchar(36)" &&
				new RegExp(`regexp_like\\(\\s*\`?${column.name}\`?`, "i").test(
					row.CHECK_CLAUSE,
				)
			) {
				column.type = "uuid";
			}
		}
	}

	const byIndex = new Map<string, { table: string; columns: string[] }>();
	for (const row of indexes) {
		if (row.NON_UNIQUE === 1 || !row.COLUMN_NAME) continue;
		// PRIMARY is the primary key, already captured per column.
		if (row.INDEX_NAME === "PRIMARY") continue;
		const key = `${row.TABLE_NAME}/${row.INDEX_NAME}`;
		const entry = byIndex.get(key) ?? { table: row.TABLE_NAME, columns: [] };
		entry.columns.push(row.COLUMN_NAME);
		byIndex.set(key, entry);
	}
	for (const entry of byIndex.values()) {
		const table = observed[entry.table.toLowerCase()];
		if (!table) continue;
		// Emulation columns mark conditional uniques, excluded just like PostgreSQL partial indexes.
		if (entry.columns.some((name) => name.startsWith("senly_"))) continue;
		table.uniques.push([...entry.columns].sort());
	}

	const fkByName = new Map<
		string,
		{
			table: string;
			name: string;
			columns: string[];
			targetTable: string;
			targetColumns: string[];
			onDelete: string;
			onUpdate: string;
		}
	>();
	for (const row of foreignKeys) {
		const key = `${row.TABLE_NAME}/${row.CONSTRAINT_NAME}`;
		const entry = fkByName.get(key) ?? {
			table: row.TABLE_NAME,
			name: row.CONSTRAINT_NAME,
			columns: [],
			targetTable: row.REFERENCED_TABLE_NAME,
			targetColumns: [],
			onDelete: row.DELETE_RULE,
			onUpdate: row.UPDATE_RULE,
		};
		entry.columns.push(row.COLUMN_NAME);
		entry.targetColumns.push(row.REFERENCED_COLUMN_NAME);
		fkByName.set(key, entry);
	}
	for (const entry of fkByName.values()) {
		const table = observed[entry.table.toLowerCase()];
		if (!table) continue;
		// The constraint is NO ACTION so MySQL allows the CHECK/generated-column shape; the trigger holds the real action.
		const emulatedAction = (
			operation: "delete" | "update",
		): string | undefined => {
			const trigger = emulationTriggers.find(
				(candidate) =>
					candidate.TRIGGER_NAME ===
						mysqlForeignKeyTriggerName(entry.table, entry.name, operation) &&
					candidate.EVENT_OBJECT_TABLE === entry.targetTable,
			);
			if (!trigger) return undefined;
			if (/delete\s+from/i.test(trigger.ACTION_STATEMENT)) return "CASCADE";
			if (/set\s+.*=\s*null/i.test(trigger.ACTION_STATEMENT)) return "SET NULL";
			return undefined;
		};
		table.foreignKeys.push({
			name: entry.name,
			columns: entry.columns,
			targetTable: entry.targetTable,
			targetColumns: entry.targetColumns,
			onDelete: emulatedAction("delete") ?? entry.onDelete,
			onUpdate: emulatedAction("update") ?? entry.onUpdate,
		});
	}

	for (const row of checks) {
		const table = observed[row.TABLE_NAME.toLowerCase()];
		if (!table) continue;
		table.checks.push(row.CONSTRAINT_NAME);
	}

	for (const table of Object.values(observed)) {
		table.uniques = sortKeyLists(table.uniques);
		table.checks.sort();
	}
	return observed;
};

export const runMysql = async (
	oracle: MysqlOracle,
	statement: string,
): Promise<StatementResult> => {
	try {
		await oracle.connection.query(statement);
		return { ok: true };
	} catch (error) {
		const sqlstate =
			error instanceof Object &&
			"sqlState" in error &&
			error.sqlState !== undefined
				? String(error.sqlState)
				: "";
		const rawMessage =
			error instanceof Error
				? error.message
				: error instanceof Object &&
					  "message" in error &&
					  error.message !== undefined
					? String(error.message)
					: "";
		return {
			ok: false,
			sqlstate,
			message: rawMessage.split("\n")[0] ?? "",
		};
	}
};
