/**
 * The PostgreSQL half of the oracle: apply generated DDL to a real server,
 * introspect what was actually created, and run write sequences against it.
 */
import { Pool } from "pg";

import type { Container } from "@/harness/oracle/docker";
import { POSTGRES_IMAGE, startContainer } from "@/harness/oracle/docker";
import type { Observed } from "@/harness/oracle/observed";
import { canonicalType, sortKeyLists } from "@/harness/oracle/observed";

export interface PostgresOracle {
	pool: Pool;
	container: Container;
	/** Drop and recreate the working schema so each case starts clean. */
	reset(): Promise<void>;
	teardown(): Promise<void>;
}

const SCHEMA = "harness";

export const startPostgres = async (): Promise<PostgresOracle> => {
	const container = await startContainer({
		image: POSTGRES_IMAGE,
		containerPort: 5432,
		env: {
			POSTGRES_PASSWORD: "harness",
			POSTGRES_USER: "harness",
			POSTGRES_DB: "harness",
		},
		ready: async (readyPort) => {
			const probe = new Pool({
				connectionString: connectionString(readyPort),
				connectionTimeoutMillis: 1_000,
			});
			try {
				await probe.query("select 1");
			} finally {
				await probe.end().catch(() => {});
			}
		},
	});

	const pool = new Pool({
		connectionString: connectionString(container.port),
		max: 4,
	});
	const reset = async (): Promise<void> => {
		await pool.query(`drop schema if exists ${SCHEMA} cascade`);
		await pool.query(`create schema ${SCHEMA}`);
		await pool.query(`set search_path to ${SCHEMA}`);
	};
	await reset();

	return {
		pool,
		container,
		reset,
		teardown: async () => {
			await pool.end().catch(() => {});
			container.stop();
		},
	};
};

const connectionString = (port: number): string =>
	`postgresql://harness:harness@127.0.0.1:${port}/harness`;

/**
 * Apply a statement list, stopping at `limit` statements.
 *
 * `limit` is what makes mid-DDL fault injection possible: applying a prefix
 * leaves the server in exactly the state a migration interrupted at that point
 * would. PostgreSQL has transactional DDL, so the prefix is applied
 * autocommitted, one statement at a time — the interesting state is the one
 * that survives, not the one that rolls back.
 */
export const applyPostgres = async (
	oracle: PostgresOracle,
	statements: readonly string[],
	limit = statements.length,
): Promise<{
	applied: number;
	error?: { statement: string; message: string };
}> => {
	const client = await oracle.pool.connect();
	try {
		await client.query(`set search_path to ${SCHEMA}`);
		let applied = 0;
		for (const statement of statements.slice(0, limit)) {
			if (!statement.trim() || statement.trim().startsWith("--")) continue;
			try {
				await client.query(statement);
				applied += 1;
			} catch (error) {
				const rawMessage =
					error instanceof Error ? error.message : String(error);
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
	} finally {
		client.release();
	}
};

export const introspectPostgres = async (
	oracle: PostgresOracle,
): Promise<Observed> => {
	const tables = await oracle.pool.query<{ table_name: string }>(
		`select table_name from information_schema.tables
      where table_schema = $1 and table_type = 'BASE TABLE'
      order by table_name`,
		[SCHEMA],
	);

	const columns = await oracle.pool.query<{
		table_name: string;
		column_name: string;
		data_type: string;
		udt_name: string;
		character_maximum_length: number | null;
		is_nullable: string;
		column_default: string | null;
		is_identity: string;
	}>(
		`select table_name, column_name, data_type, udt_name,
            character_maximum_length, is_nullable, column_default, is_identity
       from information_schema.columns
      where table_schema = $1
      order by table_name, ordinal_position`,
		[SCHEMA],
	);

	const primaryKeys = await oracle.pool.query<{
		table_name: string;
		column_name: string;
	}>(
		`select tc.table_name, kcu.column_name
       from information_schema.table_constraints tc
       join information_schema.key_column_usage kcu
         on kcu.constraint_name = tc.constraint_name
        and kcu.table_schema = tc.table_schema
      where tc.table_schema = $1 and tc.constraint_type = 'PRIMARY KEY'`,
		[SCHEMA],
	);

	// Unique INDEXES, not unique constraints: the generator emits
	// `create unique index`, which never appears in table_constraints.
	const uniques = await oracle.pool.query<{
		table_name: string;
		index_name: string;
		column_names: string[];
		is_partial: boolean;
	}>(
		`select t.relname as table_name,
            i.relname as index_name,
            array_agg(a.attname::text order by a.attnum) as column_names,
            (ix.indpred is not null) as is_partial
       from pg_index ix
       join pg_class i on i.oid = ix.indexrelid
       join pg_class t on t.oid = ix.indrelid
       join pg_namespace n on n.oid = t.relnamespace
       left join pg_attribute a on a.attrelid = t.oid and a.attnum = any(ix.indkey)
      where n.nspname = $1 and ix.indisunique and not ix.indisprimary
      group by t.relname, i.relname, ix.indpred`,
		[SCHEMA],
	);

	const foreignKeys = await oracle.pool.query<{
		table_name: string;
		constraint_name: string;
		columns: string[];
		target_table: string;
		target_columns: string[];
		on_delete: string;
		on_update: string;
	}>(
		`select c.relname as table_name,
            con.conname as constraint_name,
            (select array_agg(att.attname::text order by ord)
               from unnest(con.conkey) with ordinality as k(attnum, ord)
               join pg_attribute att on att.attrelid = con.conrelid and att.attnum = k.attnum) as columns,
            tc.relname as target_table,
            (select array_agg(att.attname::text order by ord)
               from unnest(con.confkey) with ordinality as k(attnum, ord)
               join pg_attribute att on att.attrelid = con.confrelid and att.attnum = k.attnum) as target_columns,
            con.confdeltype as on_delete,
            con.confupdtype as on_update
       from pg_constraint con
       join pg_class c on c.oid = con.conrelid
       join pg_class tc on tc.oid = con.confrelid
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = $1 and con.contype = 'f'`,
		[SCHEMA],
	);

	const checks = await oracle.pool.query<{
		table_name: string;
		constraint_name: string;
	}>(
		`select c.relname as table_name, con.conname as constraint_name
       from pg_constraint con
       join pg_class c on c.oid = con.conrelid
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = $1 and con.contype = 'c'`,
		[SCHEMA],
	);

	const observed: Observed = {};
	for (const { table_name } of tables.rows) {
		observed[table_name.toLowerCase()] = {
			name: table_name,
			columns: [],
			uniques: [],
			foreignKeys: [],
			checks: [],
		};
	}

	const primaryKeyed = new Set(
		primaryKeys.rows.map((row) => `${row.table_name}.${row.column_name}`),
	);

	for (const row of columns.rows) {
		const table = observed[row.table_name.toLowerCase()];
		if (!table) continue;
		const rawType =
			row.data_type === "character varying" && row.character_maximum_length
				? `varchar(${row.character_maximum_length})`
				: row.data_type === "ARRAY"
					? "array"
					: row.data_type;
		table.columns.push({
			name: row.column_name,
			rawType,
			type: canonicalType(rawType),
			nullable: row.is_nullable === "YES",
			// `bigserial` compiles to `bigint` with a nextval() default, which is the
			// auto-increment, not a user default — so it is reported as a default on
			// postgres and as `auto_increment` on MySQL. Treating a sequence default
			// as "not a default" is what lets the two agree.
			hasDefault:
				row.column_default !== null &&
				!row.column_default.startsWith("nextval("),
			primaryKey: primaryKeyed.has(`${row.table_name}.${row.column_name}`),
			autoIncrement:
				row.is_identity === "YES" ||
				(row.column_default?.startsWith("nextval(") ?? false),
		});
	}

	for (const row of uniques.rows) {
		const table = observed[row.table_name.toLowerCase()];
		// Partial unique indexes are excluded from the comparable set: they are not
		// whole-table unique keys, and MySQL expresses them through a generated
		// column instead. See `expectedUniques`.
		if (!table || row.is_partial) continue;
		table.uniques.push([...(row.column_names ?? [])].sort());
	}

	const action = (code: string): string =>
		({
			a: "NO ACTION",
			r: "RESTRICT",
			c: "CASCADE",
			n: "SET NULL",
			d: "SET DEFAULT",
		})[code] ?? code;

	for (const row of foreignKeys.rows) {
		const table = observed[row.table_name.toLowerCase()];
		if (!table) continue;
		table.foreignKeys.push({
			name: row.constraint_name,
			columns: [...(row.columns ?? [])],
			targetTable: row.target_table,
			targetColumns: [...(row.target_columns ?? [])],
			onDelete: action(row.on_delete),
			onUpdate: action(row.on_update),
		});
	}

	for (const row of checks.rows) {
		const table = observed[row.table_name.toLowerCase()];
		if (!table) continue;
		table.checks.push(row.constraint_name);
	}

	for (const table of Object.values(observed)) {
		table.uniques = sortKeyLists(table.uniques);
		table.checks.sort();
	}
	return observed;
};

export interface StatementResult {
	ok: boolean;
	sqlstate?: string;
	message?: string;
}

export const runPostgres = async (
	oracle: PostgresOracle,
	statement: string,
): Promise<StatementResult> => {
	const client = await oracle.pool.connect();
	try {
		await client.query(`set search_path to ${SCHEMA}`);
		await client.query(statement);
		return { ok: true };
	} catch (error) {
		const sqlstate =
			error instanceof Object && "code" in error && error.code !== undefined
				? String(error.code)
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
	} finally {
		client.release();
	}
};
