import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { MySQLHarness } from "@/test-support/mysql-harness";
import {
	createMySQLHarness,
	integrationUnavailableReason,
} from "@/test-support/mysql-harness";

import { createDatabaseLane } from "../src/lanes/database";
import type { DatabaseLane } from "../src/lanes/database";
import type { QueryRequest, QueryResult } from "../src/lanes/database/contract";
import { StudioDatabaseError } from "../src/lanes/database/errors";
import { verifyConsoleReadOnly } from "./support/console-read-only";

const rejection = async (
	run: () => Promise<QueryResult>,
): Promise<StudioDatabaseError> => {
	try {
		await run();
	} catch (error) {
		if (error instanceof StudioDatabaseError) return error;
		throw error;
	}
	throw new Error("expected the lane to reject, but it resolved");
};

const NOTES = [
	["alpha", "50% off deal", "10.50"],
	["bravo", null, "20.00"],
	["charlie", "plain", "30.00"],
	["delta", "another 50 percent", "40.00"],
	["echo", "last", "50.00"],
] as const;

describe.skipIf(integrationUnavailableReason() !== null)(
	"studio database lane (real MySQL)",
	() => {
		let kit: MySQLHarness;
		let lane: DatabaseLane;
		let readOnlyLane: DatabaseLane;
		let run = 0;
		let schema = "";

		const query = (
			sql: string,
			confirmationToken?: string,
		): Promise<QueryResult> => {
			const request: QueryRequest = {
				sql,
				runId: `run-mysql${String(++run).padStart(6, "0")}`,
			};
			if (confirmationToken !== undefined) {
				request.confirmationToken = confirmationToken;
			}
			return lane.query(request);
		};

		beforeAll(async () => {
			kit = await createMySQLHarness();
			schema = String(kit.connectionOptions.database);
			await kit.pool.query(
				"create table customers (id varchar(36) primary key, email varchar(120) not null unique)",
			);
			await kit.pool.query(
				`create table notes (
					id int auto_increment primary key,
					customer_id varchar(36) null,
					title varchar(40) not null,
					body text null,
					score decimal(10,2) not null,
					state enum('open','closed') not null default 'open',
					created date not null default (curdate()),
					constraint notes_customer foreign key (customer_id) references customers (id) on delete cascade,
					index notes_title (title)
				)`,
			);
			await kit.pool.query(
				"insert into customers values ('c1', 'a@example.com')",
			);
			for (const [title, body, score] of NOTES) {
				await kit.pool.query(
					"insert into notes (customer_id, title, body, score) values ('c1', ?, ?, ?)",
					[title, body, score],
				);
			}
			lane = createDatabaseLane({
				database: kit.pool,
				schemaIR: { tables: [{ name: "customers" }] },
				readOnly: false,
			});
			readOnlyLane = createDatabaseLane({
				database: kit.pool,
				readOnly: true,
			});
		}, 240_000);

		afterAll(async () => {
			await lane?.close();
			await readOnlyLane?.close();
			await kit?.teardown();
		});

		it("protects billing and application tables on a writable Studio connector", async () => {
			await verifyConsoleReadOnly(kit.pool, "notes");
		});

		it("lists the tables with columns, keys and indexes", async () => {
			const snapshot = await lane.schema();
			expect(snapshot.dialect).toBe("mysql");
			const notes = snapshot.tables.find((table) => table.name === "notes");
			expect(notes?.schema).toBe(schema);
			expect(notes?.primaryKey).toEqual(["id"]);
			expect(notes?.columns.map((column) => column.name)).toEqual([
				"id",
				"customer_id",
				"title",
				"body",
				"score",
				"state",
				"created",
			]);
			expect(
				notes?.columns.find((column) => column.name === "state"),
			).toMatchObject({ enumValues: ["open", "closed"], hasDefault: true });
			expect(notes?.columns[0]).toMatchObject({
				isPrimaryKey: true,
				isGenerated: true,
			});
			expect(notes?.foreignKeys).toEqual([
				{
					name: "notes_customer",
					columns: ["customer_id"],
					referencedTable: "customers",
					referencedColumns: ["id"],
					onDelete: "CASCADE",
					onUpdate: null,
				},
			]);
			expect(notes?.indexes).toContainEqual({
				name: "notes_title",
				columns: ["title"],
				unique: false,
			});
			expect(
				snapshot.tables.find((table) => table.name === "customers")?.senlyOwned,
			).toBe(true);
		});

		it("pages rows with a sort and counts them under filters", async () => {
			const page = await lane.rows({
				table: "notes",
				schema,
				limit: 2,
				offset: 1,
				sort: { column: "title", direction: "desc" },
				filters: [],
			});
			expect(
				page.rows.map((row) => row[page.columns.indexOf("title")]),
			).toEqual(["delta", "charlie"]);

			const filtered = {
				table: "notes",
				schema,
				filters: [
					{ column: "body", operator: "contains", value: "50%" },
				] as const,
			};
			const count = await lane.count({
				...filtered,
				filters: [...filtered.filters],
			});
			expect(count.count).toBe(1);
			const all = await lane.count({
				table: "notes",
				schema,
				filters: [],
			});
			expect(all.count).toBe(NOTES.length);
		});

		it("runs a read in a read-only transaction and refuses a write hidden in it", async () => {
			const result = await query(
				"select title, score from notes order by id limit 2",
			);
			expect(result.statements[0]).toMatchObject({
				kind: "rows",
				columns: ["title", "score"],
				rows: [
					["alpha", "10.50"],
					["bravo", "20.00"],
				],
			});

			const refused = await rejection(() =>
				query("select 1 /*!50000 into outfile '/tmp/senly' */"),
			);
			expect(refused.code).toBe("write_statement");
		});

		it("previews a write, refuses it when read-only, and applies it once confirmed", async () => {
			const sql = "update notes set title = 'ALPHA' where title = 'alpha'";

			const readOnlyAttempt = await rejection(() =>
				readOnlyLane.query({ sql, runId: "run-mysqlro0001" }),
			);
			expect(readOnlyAttempt.code).toBe("read_only_connector");

			await lane.schema();
			const preview = await rejection(() => query(sql));
			expect(preview.code).toBe("confirmation_required");
			expect(preview.preview?.statements[0]).toMatchObject({
				kind: "update",
				tables: ["notes"],
			});

			const applied = await query(sql, preview.preview?.token);
			expect(applied.statements[0]).toMatchObject({
				kind: "write",
				write: { kind: "update", tables: ["notes"], applied: 1 },
			});
			const [rows] = await kit.pool.query(
				"select count(*) as n from notes where title = 'ALPHA'",
			);
			expect(rows).toEqual([{ n: 1 }]);
		});

		it("turns a runaway read into a timeout", async () => {
			const error = await rejection(() =>
				lane.query({
					sql: "select count(*) from information_schema.columns a, information_schema.columns b, information_schema.columns c",
					runId: "run-mysqlslow01",
					timeoutMs: 300,
				}),
			);
			expect(error).toBeInstanceOf(StudioDatabaseError);
			expect(error.code).toBe("timeout");
		});
	},
);
