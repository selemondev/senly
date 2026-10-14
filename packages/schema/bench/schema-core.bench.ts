import os from "node:os";

import type { BenchCompareOptions } from "vitest";
import { describe, test } from "vitest";

import type { SchemaIR } from "../src/engine/index.js";
import {
	buildSchema,
	generateSQL,
	generateTriggers,
} from "../src/engine/index.js";
import type { TableBuilder } from "../src/index.js";
import { createTables, FIXTURE_SIZES } from "./fixtures.js";

const BENCHMARK_OPTIONS = {
	time: 1_000,
	warmupTime: 250,
	iterations: 5,
	warmupIterations: 2,
} satisfies BenchCompareOptions;

interface Fixture {
	name: string;
	tableCount: number;
	tables: Record<string, TableBuilder>;
	schema: SchemaIR;
}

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

const benchmark = (name: string, fn: () => void): void => {
	test(name, async ({ bench }) => {
		await bench(name, fn).run(BENCHMARK_OPTIONS);
	});
};

for (const fixture of fixtures) {
	describe(`${fixture.name} schema (${fixture.tableCount} tables)`, () => {
		benchmark("buildSchema", () => {
			const schema = buildSchema({ tables: fixture.tables });
			if (schema.tables.length !== fixture.tableCount) {
				throw new Error("benchmark schema lost tables");
			}
		});

		benchmark("generateSQL:postgres", () => {
			const result = generateSQL({
				dialect: "postgres",
				schema: fixture.schema,
			});
			if (result.sql.length === 0) throw new Error("empty PostgreSQL output");
		});

		benchmark("generateSQL:mysql", () => {
			const result = generateSQL({
				dialect: "mysql",
				schema: fixture.schema,
			});
			if (result.sql.length === 0) throw new Error("empty MySQL output");
		});

		benchmark("generateTriggers:postgres", () => {
			const result = generateTriggers({
				dialect: "postgres",
				schema: fixture.schema,
			});
			if (result.sql.length === 0) throw new Error("empty PostgreSQL guards");
		});

		benchmark("generateTriggers:mysql", () => {
			const result = generateTriggers({
				dialect: "mysql",
				schema: fixture.schema,
			});
			if (result.sql.length === 0) throw new Error("empty MySQL guards");
		});

		benchmark("end-to-end", () => {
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
		});
	});
}
