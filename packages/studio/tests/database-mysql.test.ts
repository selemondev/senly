import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";

import type {
	QueryRequest,
	SchemaSnapshot,
} from "../src/lanes/database/contract";
import { StudioDatabaseError } from "../src/lanes/database/errors";
import { resolveSqlExecutor } from "../src/lanes/database/executor";
import type { SqlExecutor } from "../src/lanes/database/executor";
import { introspectMysql } from "../src/lanes/database/introspect-mysql";
import { countRows, readRows } from "../src/lanes/database/read";
import {
	classifyStatement,
	dmlInfo,
	runQuery,
	splitStatements,
} from "../src/lanes/database/run";

const rejection = async <T>(
	run: () => Promise<T>,
): Promise<StudioDatabaseError> => {
	try {
		await run();
	} catch (error) {
		if (error instanceof StudioDatabaseError) return error;
		throw error;
	}
	throw new Error("expected the call to reject with StudioDatabaseError");
};

type Answer =
	| { fields: string[]; rows: unknown[][] }
	| { affectedRows: number }
	| { error: { code: string; message: string } };

const mysqlPool = (answer: (sql: string) => Answer) => {
	const sent: string[] = [];
	const prepared: Array<{ sql: string; values: unknown[] }> = [];
	const pool = {
		getConnection: async () => ({
			connection: {
				query: (options: { sql: string; rowsAsArray: boolean }) => {
					sent.push(options.sql);
					const query = new EventEmitter();
					queueMicrotask(() => {
						const reply = answer(options.sql);
						if ("error" in reply) {
							query.emit(
								"error",
								Object.assign(new Error(reply.error.message), reply.error),
							);
						} else if ("affectedRows" in reply) {
							query.emit("fields", undefined);
							query.emit("result", { affectedRows: reply.affectedRows });
						} else {
							query.emit(
								"fields",
								reply.fields.map((name) => ({ name })),
							);
							for (const row of reply.rows) {
								query.emit(
									"result",
									options.rowsAsArray
										? row
										: Object.fromEntries(
												reply.fields.map((name, index) => [name, row[index]]),
											),
								);
							}
						}
						query.emit("end");
					});
					return query;
				},
			},
			execute: async (options: { sql: string; values: unknown[] }) => {
				prepared.push({ sql: options.sql, values: options.values });
				const reply = answer(options.sql);
				if ("error" in reply) throw reply.error;
				if ("affectedRows" in reply) return [reply, undefined];
				return [reply.rows, reply.fields.map((name) => ({ name }))];
			},
			release: () => undefined,
		}),
	};
	return { pool, sent, prepared };
};

const CONTROL = [
	/^start transaction/,
	/^set session /,
	/^commit$/,
	/^rollback$/,
];

const parseError = {
	error: { code: "ER_PARSE_ERROR", message: "You have an error" },
};

const standard = (sql: string): Answer | null => {
	if (sql === "select 1; select 2") return parseError;
	if (sql === "select connection_id() as pid") {
		return { fields: ["pid"], rows: [["77"]] };
	}
	if (CONTROL.some((pattern) => pattern.test(sql))) {
		return { fields: [], rows: [] };
	}
	return null;
};

describe("mysql statement scanning", () => {
	const split = (sql: string): string[] =>
		splitStatements(sql, "mysql").map((statement) => statement.sql);

	it("keeps semicolons inside backslash strings, backticks and comments", () => {
		expect(split("select 'it\\'s; fine'; select 2")).toEqual([
			"select 'it\\'s; fine'",
			"select 2",
		]);
		expect(split("select 1 as `a;b`; select 2")).toEqual([
			"select 1 as `a;b`",
			"select 2",
		]);
		expect(split("select 1 # one; two\n; select 2")).toEqual([
			"select 1 # one; two",
			"select 2",
		]);
		expect(split("select 1 /* a; b */; select 2")).toEqual([
			"select 1 /* a; b */",
			"select 2",
		]);
	});

	it("reads a double dash without a space as arithmetic, not a comment", () => {
		expect(split("select 1 --1; select 2")).toEqual([
			"select 1 --1",
			"select 2",
		]);
		expect(split("select 1 -- note; hidden\n; select 2")).toEqual([
			"select 1 -- note; hidden",
			"select 2",
		]);
	});

	it("does not open dollar quotes", () => {
		expect(split("select 1 as a$x$; select 2 as b$x$")).toHaveLength(2);
		expect(split("select $$; select 2")).toHaveLength(2);
	});

	it("classifies reads, explains and refusals", () => {
		const kind = (sql: string) => classifyStatement(sql, "mysql");
		expect(kind("select 1")).toBe("rows");
		expect(kind("show tables")).toBe("rows");
		expect(kind("describe invoices")).toBe("rows");
		expect(kind("explain format=json select 1")).toBe("explain");
		expect(kind("explain analyze select 1")).toBe("explain");
		expect(kind("explain delete from t")).toBe("write");
		expect(kind("select * from t lock in share mode")).toBe("write");
		expect(kind("select * from t for update")).toBe("write");
		expect(kind("select 1 into outfile '/tmp/x'")).toBe("write");
		expect(kind("select /*!50000 1 */ 1")).toBe("write");
		expect(kind("drop table t")).toBe("write");
		expect(kind("insert into t values (1)")).toBe("write");
	});

	it("reads the target table of insert, update and delete", () => {
		const info = (sql: string) => dmlInfo(sql, "mysql");
		expect(info("insert ignore into `my t` values (1)")).toEqual({
			kind: "insert",
			tables: ["my t"],
		});
		expect(info("insert t values (1)")).toEqual({
			kind: "insert",
			tables: ["t"],
		});
		expect(info("update low_priority ignore db.t set a = 1")).toEqual({
			kind: "update",
			tables: ["db.t"],
		});
		expect(info("delete quick from t where id = 1")).toEqual({
			kind: "delete",
			tables: ["t"],
		});
		expect(info("delete t1 from t1 join t2 on 1")).toBeNull();
		expect(info("/*!50000 delete from t */")).toBeNull();
	});
});

describe("mysql table reads", () => {
	const snapshot: SchemaSnapshot = {
		dialect: "mysql",
		capturedAt: "2026-01-01T00:00:00.000Z",
		readOnly: false,
		schemaHash: "0".repeat(32),
		tables: [
			{
				schema: "shop",
				name: "invoices",
				primaryKey: ["id"],
				foreignKeys: [],
				indexes: [],
				approximateRowCount: null,
				senlyOwned: true,
				columns: [
					{
						name: "id",
						dataType: "varchar(36)",
						nullable: false,
						isPrimaryKey: true,
						isUnique: true,
						hasDefault: false,
						defaultExpression: null,
						isGenerated: false,
						enumValues: null,
						maxLength: 36,
						ordinal: 1,
					},
					{
						name: "status",
						dataType: "varchar(20)",
						nullable: false,
						isPrimaryKey: false,
						isUnique: false,
						hasDefault: false,
						defaultExpression: null,
						isGenerated: false,
						enumValues: null,
						maxLength: 20,
						ordinal: 2,
					},
				],
			},
		],
	};

	const recording = () => {
		const calls: Array<{ text: string; params: readonly unknown[] }> = [];
		const executor: SqlExecutor = {
			dialect: "mysql",
			query: async <T>(text: string, params: readonly unknown[]) => {
				calls.push({ text, params });
				// SAFETY: test stub returns the fixture row shape expected by readRows/countRows
				return { rows: [{ id: "a", status: "paid", total: "3" }] as T[] };
			},
			session: () => {
				throw new Error("reads never open a session");
			},
		};
		return { calls, executor };
	};

	it("quotes with backticks, binds with ? and inlines the page", async () => {
		const { executor, calls } = recording();
		const page = await readRows(executor, snapshot, {
			table: "invoices",
			schema: "shop",
			limit: 25,
			offset: 50,
			sort: { column: "status", direction: "desc" },
			filters: [
				{ column: "status", operator: "eq", value: "paid" },
				{ column: "id", operator: "contains", value: "50%_off!" },
				{ column: "status", operator: "is_null" },
			],
		});
		expect(calls).toEqual([
			{
				text:
					"select `id`, `status` from `shop`.`invoices`" +
					" where `status` = ? and cast(`id` as char) like ? escape '!'" +
					" and `status` is null" +
					" order by `status` desc, `id` asc limit 25 offset 50",
				params: ["paid", "%50!%!_off!!%"],
			},
		]);
		expect(page.rows).toEqual([["a", "paid"]]);
	});

	it("counts through the same filters", async () => {
		const { executor, calls } = recording();
		await countRows(executor, snapshot, {
			table: "invoices",
			schema: "shop",
			filters: [{ column: "id", operator: "starts_with", value: "in_" }],
		});
		expect(calls[0]).toEqual({
			text: "select count(*) as total from `shop`.`invoices` where cast(`id` as char) like ? escape '!'",
			params: ["in!_%"],
		});
	});
});

describe("payment attempt payer search", () => {
	const column = (name: string, ordinal: number) => ({
		name,
		dataType: "varchar(64)",
		nullable: false,
		isPrimaryKey: name === "id",
		isUnique: name === "id",
		hasDefault: false,
		defaultExpression: null,
		isGenerated: false,
		enumValues: null,
		maxLength: 64,
		ordinal,
	});
	const snapshot: SchemaSnapshot = {
		dialect: "mysql",
		capturedAt: "2026-01-01T00:00:00.000Z",
		readOnly: false,
		schemaHash: "0".repeat(32),
		tables: [
			{
				schema: "shop",
				name: "payment_attempts",
				primaryKey: ["id"],
				foreignKeys: [],
				indexes: [],
				approximateRowCount: null,
				senlyOwned: true,
				columns: [column("id", 1), column("payer_identifier", 2)],
			},
		],
	};

	it.each(["+254708374149", "254708374149", "0708374149"])(
		"matches the stored 254 payer when searched as %s",
		async (spelling) => {
			const params: unknown[] = [];
			const executor: SqlExecutor = {
				dialect: "mysql",
				query: async (_text: string, bound: readonly unknown[]) => {
					params.push(...bound);
					return { rows: [] };
				},
				session: () => {
					throw new Error("reads never open a session");
				},
			};
			await readRows(executor, snapshot, {
				table: "payment_attempts",
				schema: "shop",
				limit: 25,
				offset: 0,
				filters: [
					{ column: "payer_identifier", operator: "contains", value: spelling },
				],
			});
			expect(params[0]).toBe("%254708374149%");
		},
	);
});

describe("mysql schema listing", () => {
	it("maps information_schema rows to tables, keys and indexes", async () => {
		const executor: SqlExecutor = {
			dialect: "mysql",
			session: () => {
				throw new Error("unused");
			},
			query: async <T>(text: string) => {
				if (text.includes("from information_schema.key_column_usage")) {
					// SAFETY: test stub matches introspectMysql's ForeignKeyRow query
					return {
						rows: [
							{
								schema_name: "shop",
								table_name: "invoices",
								constraint_name: "fk_customer",
								column_name: "customer_id",
								target_schema: "shop",
								target_table: "customers",
								target_column: "id",
								delete_rule: "CASCADE",
								update_rule: "NO ACTION",
							},
						] as T[],
					};
				}
				if (text.includes("from information_schema.statistics")) {
					// SAFETY: test stub matches introspectMysql's IndexRow query
					return {
						rows: [
							["PRIMARY", "id", 0],
							["by_status", "status", 1],
							["by_status", "created_at", 1],
							["uq_number", "number", 0],
						].map(([index_name, column_name, non_unique]) => ({
							schema_name: "shop",
							table_name: "invoices",
							index_name,
							column_name,
							non_unique,
						})) as T[],
					};
				}
				if (text.includes("from information_schema.columns")) {
					type ColumnOverrides = {
						data_type?: string;
						column_type?: string;
						character_maximum_length?: string | null;
						is_nullable?: string;
						column_default?: string | null;
						extra?: string;
					};
					const column = (
						column_name: string,
						ordinal_position: string,
						extra: ColumnOverrides,
					) => ({
						table_schema: "shop",
						table_name: "invoices",
						column_name,
						data_type: "varchar",
						column_type: "varchar(36)",
						character_maximum_length: "36",
						is_nullable: "NO",
						column_default: null,
						extra: "",
						ordinal_position,
						...extra,
					});
					// SAFETY: test stub matches introspectMysql's ColumnRow query
					return {
						rows: [
							column("id", "1", {}),
							column("number", "2", {
								data_type: "int",
								column_type: "int unsigned",
								character_maximum_length: null,
								extra: "auto_increment",
							}),
							column("status", "3", {
								data_type: "enum",
								column_type: "enum('open','it''s paid')",
								is_nullable: "YES",
								column_default: "open",
							}),
						] as T[],
					};
				}
				if (text.includes("table_rows")) {
					// SAFETY: test stub matches introspectMysql's EstimateRow query
					return {
						rows: [
							{
								schema_name: "shop",
								table_name: "invoices",
								row_estimate: "120",
							},
						] as T[],
					};
				}
				// SAFETY: test stub matches introspectMysql's TableRow query
				return {
					rows: [
						{ table_schema: "shop", table_name: "invoices" },
						{ table_schema: "shop", table_name: "orders" },
					] as T[],
				};
			},
		};

		const tables = await introspectMysql(executor, new Set(["invoices"]));
		const invoices = tables.find((table) => table.name === "invoices");
		expect(tables.map((table) => table.name)).toEqual(["invoices", "orders"]);
		expect(invoices).toMatchObject({
			schema: "shop",
			senlyOwned: true,
			primaryKey: ["id"],
			approximateRowCount: 120,
			indexes: [
				{ name: "by_status", columns: ["status", "created_at"], unique: false },
				{ name: "uq_number", columns: ["number"], unique: true },
			],
			foreignKeys: [
				{
					name: "fk_customer",
					columns: ["customer_id"],
					referencedTable: "customers",
					referencedColumns: ["id"],
					onDelete: "CASCADE",
					onUpdate: null,
				},
			],
		});
		const [id, number, status] = invoices?.columns ?? [];
		expect(id).toMatchObject({ isPrimaryKey: true, maxLength: 36, ordinal: 1 });
		expect(number).toMatchObject({
			dataType: "int unsigned",
			isGenerated: true,
			hasDefault: true,
			isUnique: true,
			maxLength: null,
		});
		expect(status).toMatchObject({
			dataType: "enum",
			nullable: true,
			enumValues: ["open", "it's paid"],
			defaultExpression: "open",
		});
		expect(tables.find((table) => table.name === "orders")?.senlyOwned).toBe(
			false,
		);
	});
});

describe("mysql executor", () => {
	it("recognises a mysql2 pool, promise or callback style", () => {
		const { pool } = mysqlPool(() => ({ fields: [], rows: [] }));
		expect(resolveSqlExecutor(pool).dialect).toBe("mysql");
		const callbackPool = {
			getConnection: () => undefined,
			promise: () => pool,
		};
		expect(resolveSqlExecutor(callbackPool).dialect).toBe("mysql");
	});

	it("runs a table read in a read-only transaction and restores the session", async () => {
		const { pool, sent, prepared } = mysqlPool(
			(sql) => standard(sql) ?? { fields: ["n"], rows: [["1"]] },
		);
		const executor = resolveSqlExecutor(pool, 4000);
		const result = await executor.query<{ n: string }>("select ? as n", ["1"]);
		expect(result.rows).toEqual([["1"]]);
		expect(sent).toEqual([
			"start transaction read only",
			"set session max_execution_time = 4000",
			"commit",
			"set session max_execution_time = default",
		]);
		expect(prepared).toEqual([{ sql: "select ? as n", values: ["1"] }]);
	});

	it("rolls back and reports the database's own message when a read fails", async () => {
		const { pool, sent } = mysqlPool(
			(sql) =>
				standard(sql) ?? {
					error: {
						code: "ER_NO_SUCH_TABLE",
						message: "Table 'x' doesn't exist",
					},
				},
		);
		const executor = resolveSqlExecutor(pool);
		const failure = await rejection(() =>
			executor.query("select 1 from x", []),
		);
		expect(failure).toBeInstanceOf(StudioDatabaseError);
		expect(failure.code).toBe("query_failed");
		expect(failure.message).toContain("doesn't exist");
		expect(sent).toContain("rollback");
		expect(sent.at(-1)).toBe("set session max_execution_time = default");
	});

	it("maps an execution-time interruption to a timeout", async () => {
		const { pool } = mysqlPool(
			(sql) =>
				standard(sql) ?? {
					error: { code: "ER_QUERY_TIMEOUT", message: "interrupted" },
				},
		);
		const failure = await rejection(() =>
			resolveSqlExecutor(pool).query("select sleep(9)", []),
		);
		expect(failure.code).toBe("timeout");
	});

	it("refuses to open a session on a pool that accepts two commands", async () => {
		const pool = {
			getConnection: async () => ({
				connection: {
					query: () => {
						const query = new EventEmitter();
						queueMicrotask(() => {
							query.emit("fields", [{ name: "1" }]);
							query.emit("result", [1]);
							query.emit("fields", [{ name: "2" }]);
							query.emit("result", [2]);
							query.emit("end");
						});
						return query;
					},
				},
				execute: async () => [[], []],
				release: () => undefined,
			}),
		};
		const query = resolveSqlExecutor(pool).session(async (statement) =>
			statement("select 1", []),
		);
		await expect(query).rejects.toMatchObject({ code: "console_unavailable" });
	});
});

describe("mysql console runs", () => {
	const request = (sql: string, confirmationToken?: string): QueryRequest => {
		const req: QueryRequest = {
			sql,
			runId: "run-mysql0001",
		};
		if (confirmationToken !== undefined) {
			req.confirmationToken = confirmationToken;
		}
		return req;
	};

	it("reads inside one read-only transaction and caps the rows kept", async () => {
		const manyRows = Array.from({ length: 800 }, (_, index) => [String(index)]);
		const { pool, sent } = mysqlPool(
			(sql) => standard(sql) ?? { fields: ["n"], rows: manyRows },
		);
		const result = await runQuery({
			executor: resolveSqlExecutor(pool),
			request: { ...request("select n from numbers"), rowLimit: 100 },
			signal: new AbortController().signal,
		});
		expect(result.statements[0]).toMatchObject({
			kind: "rows",
			rowCount: 100,
			truncated: true,
			truncatedBy: "rows",
			columns: ["n"],
		});
		const begin = sent.indexOf("start transaction read only");
		expect(begin).toBeGreaterThan(-1);
		expect(sent.slice(begin)).toEqual([
			"start transaction read only",
			expect.stringMatching(/^set session max_execution_time = \d+$/),
			"set session sql_select_limit = 101",
			"select n from numbers",
			"commit",
			"set session max_execution_time = default",
			"set session sql_select_limit = default",
		]);
	});

	it("previews a write, then runs it on confirmation without a transaction", async () => {
		const { pool, sent } = mysqlPool(
			(sql) =>
				standard(sql) ??
				(sql.startsWith("update")
					? { affectedRows: 3 }
					: { fields: [], rows: [] }),
		);
		const executor = resolveSqlExecutor(pool);
		const sql = "update `invoices` set status = 'void' where id = 'a'";
		const asked = await rejection(() =>
			runQuery({
				executor,
				request: request(sql),
				signal: new AbortController().signal,
				schemaHashProvider: () => "hash",
			}),
		);
		expect(asked).toMatchObject({
			code: "confirmation_required",
			preview: { statements: [{ kind: "update", tables: ["invoices"] }] },
		});
		expect(sent).toEqual([]);

		const token = asked.preview?.token ?? "";
		const confirmations = new Map();
		const first = await rejection(() =>
			runQuery({
				executor,
				request: request(sql),
				signal: new AbortController().signal,
				schemaHashProvider: () => "hash",
				confirmations,
			}),
		);
		const confirmed = await runQuery({
			executor,
			request: request(sql, first.preview?.token ?? token),
			signal: new AbortController().signal,
			schemaHashProvider: () => "hash",
			confirmations,
		});
		expect(confirmed.statements[0]).toMatchObject({
			kind: "write",
			write: { kind: "update", tables: ["invoices"], applied: 3 },
		});
		expect(sent).toContain(sql);
		expect(sent).not.toContain("start transaction read only");
	});

	it("refuses a write when Studio is read-only, before anything is sent", async () => {
		const { pool, sent } = mysqlPool(() => ({ fields: [], rows: [] }));
		await expect(
			runQuery({
				executor: resolveSqlExecutor(pool),
				request: request("delete from invoices"),
				signal: new AbortController().signal,
				readOnly: true,
			}),
		).rejects.toMatchObject({ code: "read_only_connector" });
		expect(sent).toEqual([]);
	});

	it("refuses DDL and executable comments", async () => {
		const { pool, sent } = mysqlPool(() => ({ fields: [], rows: [] }));
		for (const sql of [
			"drop table invoices",
			"select 1 /*!50000 into outfile '/x' */",
		]) {
			await expect(
				runQuery({
					executor: resolveSqlExecutor(pool),
					request: request(sql),
					signal: new AbortController().signal,
				}),
			).rejects.toMatchObject({ code: "write_statement" });
		}
		expect(sent).toEqual([]);
	});
});
