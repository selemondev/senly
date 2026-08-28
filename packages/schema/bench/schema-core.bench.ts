import os from "node:os";
import type { BenchOptions } from "vitest";
import { bench, describe } from "vitest";
import type { SchemaIR } from "../src/engine/index.js";
import {
	buildSchema,
	generateSQL,
	generateTriggers,
} from "../src/engine/index.js";
import type { TableBuilder, TableExtraInput } from "../src/index.js";
import {
	and,
	column,
	defineTable,
	foreignKey,
	immutable,
	index,
	positive,
	unique,
} from "../src/index.js";

const BENCHMARK_OPTIONS = {
	time: 1_000,
	warmupTime: 250,
	iterations: 5,
	warmupIterations: 2,
} satisfies BenchOptions;

const FIXTURE_SIZES = [
	{ name: "25-table", tables: 25 },
	{ name: "50-table", tables: 50 },
	{ name: "100-table", tables: 100 },
	{ name: "200-table", tables: 200 },
	{ name: "400-table", tables: 400 },
	{ name: "800-table", tables: 800 },
	{ name: "1,600-table", tables: 1_600 },
] as const;

interface Fixture {
	name: string;
	tableCount: number;
	tables: Record<string, TableBuilder>;
	schema: SchemaIR;
}

const createTables = (tableCount: number): Record<string, TableBuilder> => {
	const tables: Record<string, TableBuilder> = {};

	for (let tableIndex = 0; tableIndex < tableCount; tableIndex += 1) {
		const suffix = tableIndex.toString().padStart(4, "0");
		const tableKey = `table${suffix}`;
		const tableName = `bench_${suffix}`;
		const previousKey =
			tableIndex === 0
				? undefined
				: `table${(tableIndex - 1).toString().padStart(4, "0")}`;

		tables[tableKey] = defineTable(
			tableName,
			{
				id: column.id(),
				parentId:
					previousKey === undefined
						? column.bigint("parent_id")
						: column.bigint("parent_id").notNull(),
				tenantId: column.bigint("tenant_id").notNull(),
				code: column.string("code", { length: 64 }).notNull(),
				label: column.string("label", { length: 120 }),
				quantity: column.integer("quantity").notNull().default(1),
				active: column.boolean("active").notNull().default(true),
				createdAt: column.timestamptz("created_at").notNull().defaultNow(),
			},
			(table) => {
				const extras: TableExtraInput[] = [
					unique(`${tableName}_tenant_code_key`).on(table.tenantId, table.code),
					unique(`${tableName}_active_label_key`)
						.on(table.tenantId, table.label)
						.when(and(table.active.eq(true), table.label.isNotNull())),
					index(`${tableName}_tenant_idx`).on(table.tenantId),
					positive(`${tableName}_quantity_positive`, table.quantity),
				];

				if (previousKey !== undefined) {
					extras.push(
						foreignKey(`${tableName}_parent_fk`)
							.columns(table.parentId)
							.references((schema) => schema[previousKey]!.id!)
							.onDelete("restrict"),
					);
				}

				if (tableIndex % 10 === 0) extras.push(immutable());

				return extras;
			},
		);
	}

	return tables;
};

const fixtures: Fixture[] = FIXTURE_SIZES.map(
	({ name, tables: tableCount }) => {
		const tables = createTables(tableCount);
		return {
			name,
			tableCount,
			tables,
			schema: buildSchema({ tables }),
		};
	},
);

const cpu = os.cpus()[0]?.model ?? "unknown CPU";
console.info(
	`[schema benchmark] node=${process.version} platform=${process.platform} arch=${process.arch} cpu=${cpu}`,
);

for (const fixture of fixtures) {
	describe(`${fixture.name} schema (${fixture.tableCount} tables)`, () => {
		bench(
			"buildSchema",
			() => {
				const schema = buildSchema({ tables: fixture.tables });
				if (schema.tables.length !== fixture.tableCount) {
					throw new Error("benchmark schema lost tables");
				}
			},
			BENCHMARK_OPTIONS,
		);

		bench(
			"generateSQL:postgres",
			() => {
				const result = generateSQL({
					dialect: "postgres",
					schema: fixture.schema,
				});
				if (result.sql.length === 0) throw new Error("empty PostgreSQL output");
			},
			BENCHMARK_OPTIONS,
		);

		bench(
			"generateSQL:mysql",
			() => {
				const result = generateSQL({
					dialect: "mysql",
					schema: fixture.schema,
				});
				if (result.sql.length === 0) throw new Error("empty MySQL output");
			},
			BENCHMARK_OPTIONS,
		);

		bench(
			"generateTriggers:postgres",
			() => {
				const result = generateTriggers({
					dialect: "postgres",
					schema: fixture.schema,
				});
				if (result.sql.length === 0) throw new Error("empty PostgreSQL guards");
			},
			BENCHMARK_OPTIONS,
		);

		bench(
			"generateTriggers:mysql",
			() => {
				const result = generateTriggers({
					dialect: "mysql",
					schema: fixture.schema,
				});
				if (result.sql.length === 0) throw new Error("empty MySQL guards");
			},
			BENCHMARK_OPTIONS,
		);

		bench(
			"end-to-end",
			() => {
				const schema = buildSchema({ tables: fixture.tables });
				const postgresSQL = generateSQL({ dialect: "postgres", schema });
				const mysqlSQL = generateSQL({ dialect: "mysql", schema });
				const postgresTriggers = generateTriggers({
					dialect: "postgres",
					schema,
				});
				const mysqlTriggers = generateTriggers({ dialect: "mysql", schema });
				const artifactCount =
					postgresSQL.sql.length +
					mysqlSQL.sql.length +
					postgresTriggers.sql.length +
					mysqlTriggers.sql.length;

				if (artifactCount === 0) throw new Error("empty end-to-end output");
			},
			BENCHMARK_OPTIONS,
		);
	});
}
