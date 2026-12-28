import { Currency, TestClockStatus } from "@senly/shared";
import { Kysely, PostgresDialect } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as z from "zod";

import { kyselyAdapter } from "@/core/db/adapters/kysely-adapter/kysely-adapter";
import { getTables } from "@/core/db/get-tables";
import type { ModelName } from "@/core/db/hooks";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const describeIntegration = integrationUnavailableReason()
	? describe.skip
	: describe;

const UUID_V7 =
	/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const CALLER_ID = "00000000-0000-4000-8000-0000000000c1";
const PRODUCT = "00000000-0000-4000-8000-0000000000d1";
const PRICE = "00000000-0000-4000-8000-0000000000e1";

const testClock = (name: string) => ({
	name,
	frozen_time: new Date("2026-01-01T00:00:00.000Z"),
	status: TestClockStatus.READY,
	outcome_queue: {},
	simulated_results: {},
	updated_at: new Date("2026-01-01T00:00:00.000Z"),
});

type ColumnValue =
	| string
	| number
	| boolean
	| Date
	| null
	| undefined
	| string[]
	| Record<string, string | number | boolean | null>;

type DynamicRow = Record<string, ColumnValue>;

const pgErrorSchema = z.object({ code: z.string() });

const pgCodeOf = async (
	promise: Promise<unknown>,
): Promise<string | undefined> => {
	try {
		await promise;
	} catch (error) {
		const source =
			error instanceof Error && error.cause instanceof Error
				? error.cause
				: error;
		const parsed = pgErrorSchema.safeParse(source);
		return parsed.success ? parsed.data.code : undefined;
	}
	return undefined;
};

describeIntegration("adapter create", () => {
	let database: TestDatabase;
	let kysely: Kysely<Record<string, DynamicRow>>;
	const adapters: Array<[string, () => DBAdapter<SenlyOptions>]> = [
		["drizzle", () => database.adapter],
		[
			"kysely",
			() =>
				kyselyAdapter(kysely)(
					partialFake<SenlyOptions>({ version: "2026-11-26" }),
				),
		],
	];

	beforeAll(async () => {
		database = await createTestDatabase();
		kysely = new Kysely({
			dialect: new PostgresDialect({ pool: database.pool }),
		});
	}, 120_000);

	afterAll(async () => {
		await database?.teardown();
	}, 120_000);

	beforeEach(async () => {
		await database.reset();
	});

	const randomUuid = () => crypto.randomUUID();

	interface ColumnInfo {
		name: string;
		dataType: string;
		udt: string;
		nullable: boolean;
		hasDefault: boolean;
	}

	const columnsOf = async (table: string): Promise<ColumnInfo[]> => {
		const { rows } = await database.pool.query<{
			column_name: string;
			data_type: string;
			udt_name: string;
			is_nullable: string;
			column_default: string | null;
		}>(
			`select column_name, data_type, udt_name, is_nullable, column_default
			 from information_schema.columns
			 where table_schema = 'public' and table_name = $1
			 order by ordinal_position`,
			[table],
		);
		return rows.map((row) => ({
			name: row.column_name,
			dataType: row.data_type,
			udt: row.udt_name,
			nullable: row.is_nullable === "YES",
			hasDefault: row.column_default !== null,
		}));
	};

	const parentOf = async (table: string, column: string) => {
		const { rows } = await database.pool.query<{ parent: string }>(
			`select c.confrelid::regclass::text as parent
			 from pg_constraint c
			 join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
			 where c.contype = 'f' and c.conrelid = $1::regclass
			   and array_length(c.conkey, 1) = 1 and a.attname = $2`,
			[`public.${table}`, column],
		);
		return rows[0]?.parent.replaceAll('"', "");
	};

	const filler = async (column: ColumnInfo): Promise<ColumnValue> => {
		if (column.dataType === "ARRAY") return [];
		if (column.dataType === "USER-DEFINED") {
			const { rows } = await database.pool.query<{ label: string }>(
				`select enumlabel as label from pg_enum e join pg_type t on t.oid = e.enumtypid
				 where t.typname = $1 order by e.enumsortorder limit 1`,
				[column.udt],
			);
			return rows[0]?.label;
		}
		switch (column.dataType) {
			case "uuid":
				return randomUuid();
			case "integer":
			case "bigint":
			case "smallint":
			case "numeric":
				return 1;
			case "boolean":
				return false;
			case "json":
			case "jsonb":
				return {};
			case "date":
				return "2026-01-01";
			case "timestamp with time zone":
			case "timestamp without time zone":
				return new Date(
					column.name.endsWith("_end")
						? "2026-02-01T00:00:00.000Z"
						: "2026-01-01T00:00:00.000Z",
				);
			default:
				return column.name === "currency" || column.name === "settled_currency"
					? Currency.KES
					: `x${randomUuid().slice(0, 8)}`;
		}
	};

	const insertParent = async (table: string): Promise<string> => {
		if (table === "currencies") return Currency.KES;
		const columns = await columnsOf(table);
		const names: string[] = [];
		const values: unknown[] = [];
		for (const column of columns) {
			if (column.nullable || column.hasDefault) continue;
			names.push(column.name);
			values.push(
				column.name === "id" && column.dataType === "uuid"
					? randomUuid()
					: await filler(column),
			);
		}
		if (
			columns.some(
				(column) => column.name === "id" && column.dataType === "uuid",
			) &&
			!names.includes("id")
		) {
			names.push("id");
			values.push(randomUuid());
		}
		const client = await database.pool.connect();
		try {
			await client.query("set session_replication_role = replica");
			const { rows } = await client.query<{ id: string }>(
				`insert into "${table}" (${names.map((name) => `"${name}"`).join(", ")})
				 values (${names.map((_, index) => `$${index + 1}`).join(", ")})
				 returning id`,
				values.map((value) =>
					value instanceof Object && !(value instanceof Date)
						? JSON.stringify(value)
						: value,
				),
			);
			return String(rows[0]?.id);
		} finally {
			await client.query("reset session_replication_role");
			client.release();
		}
	};

	const rowFor = async (table: string, columns: ColumnInfo[]) => {
		const data: DynamicRow = {};
		for (const column of columns) {
			if (column.nullable || column.hasDefault) continue;
			if (["id", "created_at", "updated_at"].includes(column.name)) continue;
			const parent = await parentOf(table, column.name);
			data[column.name] = parent
				? await insertParent(parent)
				: await filler(column);
		}
		return data;
	};

	const modelsWithTimestamps = async () => {
		const models = Object.values(getTables());
		const found: string[] = [];
		for (const model of models) {
			const names = (await columnsOf(model.modelName)).map((c) => c.name);
			if (names.includes("updated_at") && names.includes("created_at")) {
				found.push(model.modelName);
			}
		}
		return found.toSorted();
	};

	describe.each(adapters)("%s", (_name, adapterOf) => {
		it("generates a UUIDv7 id when the row has none and reads it back", async () => {
			const adapter = adapterOf();
			const created = await adapter.create({
				model: "test_clocks",
				data: testClock("one"),
			});

			expect(created.id).toMatch(UUID_V7);
			const found = await adapter.findOne({
				model: "test_clocks",
				where: [{ field: "id", value: created.id }],
			});
			expect(found).toMatchObject({ id: created.id, name: "one" });
		}, 30_000);

		it("gives 200 rows created at once 200 distinct ids", async () => {
			const adapter = adapterOf();
			const ids = await Promise.all(
				Array.from({ length: 200 }, async (_, index) => {
					const row = await adapter.create({
						model: "test_clocks",
						data: testClock(`clock-${index}`),
					});
					return row.id;
				}),
			);
			expect(new Set(ids).size).toBe(200);
			await expect(adapter.count({ model: "test_clocks" })).resolves.toBe(200);
		}, 60_000);

		it("keeps an id the caller supplies", async () => {
			const created = await adapterOf().create({
				model: "test_clocks",
				data: { ...testClock("mine"), id: CALLER_ID },
				forceAllowId: true,
			});
			expect(created.id).toBe(CALLER_ID);
		}, 30_000);

		it("rejects a malformed caller id instead of replacing it", async () => {
			await expect(
				pgCodeOf(
					adapterOf().create({
						model: "test_clocks",
						data: { ...testClock("bad"), id: "not-a-uuid" },
						forceAllowId: true,
					}),
				),
			).resolves.toBe("22P02");
			await expect(adapterOf().count({ model: "test_clocks" })).resolves.toBe(
				0,
			);
		}, 30_000);

		it("leaves serial ids to the database", async () => {
			await database.pool.query(
				`insert into products (id, name, normalized_name, updated_at)
				 values ($1, 'Tiered', 'tiered', now())`,
				[PRODUCT],
			);
			await database.pool.query(
				`insert into prices (id, product_id, currency, model, usage_aggregation, type,
				   billing_interval, billing_interval_count, updated_at)
				 values ($1, $2, 'KES', 'TIERED', 'SUM', 'RECURRING', 'MONTH', 1, now())`,
				[PRICE, PRODUCT],
			);
			const created = await adapterOf().create({
				model: "price_tiers",
				data: { currency: "KES", price_id: PRICE, up_to: null, unit_amount: 5 },
			});
			expect(Number.isSafeInteger(created.id)).toBe(true);
			expect(created.id).toBeGreaterThan(0);
		}, 30_000);

		it("stamps updated_at equal to created_at on every table without an explicit updated_at", async () => {
			const tables = await modelsWithTimestamps();
			expect(tables.length).toBeGreaterThan(0);
			const required = [
				"credit_notes",
				"entitlement_overrides",
				"portal_sessions",
				"usage_alerts",
			];
			expect(tables).toEqual(expect.arrayContaining(required));

			const mismatches: string[] = [];
			const verified: string[] = [];
			for (const table of tables) {
				const columns = await columnsOf(table);
				let created = false;
				try {
					const data = await rowFor(table, columns);
					if (table === "usage_alerts")
						data.meter_id = await insertParent("meters");
					const id = columns.find((column) => column.name === "id");
					if (id && id.dataType === "uuid" && !id.hasDefault && !data.id) {
						data.id = randomUuid();
					}
					await adapterOf().create({
						// SAFETY: `table` comes from the migrated schema, every table of which is a registered model.
						model: table as ModelName,
						data,
						forceAllowId: "id" in data,
					});
					created = true;
				} catch (error) {
					if (required.includes(table)) throw error;
					const cause = error instanceof Error ? (error.cause ?? "") : "";
					const text = String(error) + String(cause);
					if (text.includes('column "updated_at"')) mismatches.push(table);
					continue;
				}
				verified.push(table);
				const { rows } = await database.pool.query<{
					created_at: Date;
					updated_at: Date;
				}>(`select created_at, updated_at from "${table}" limit 1`);
				const row = rows[0];
				if (
					!row ||
					!created ||
					row.updated_at.getTime() !== row.created_at.getTime()
				) {
					mismatches.push(table);
				}
				await database.unguardedQuery([table], `delete from "${table}"`);
			}
			expect(mismatches).toEqual([]);
			expect(verified).toEqual(expect.arrayContaining(required));
		}, 120_000);
	});
});
