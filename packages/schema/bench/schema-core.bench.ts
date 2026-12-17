import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";

import type { BenchCompareOptions } from "vitest";
import { describe, test } from "vitest";

import {
	buildSchema,
	generateSQL,
	generateTriggers,
} from "../src/engine/index.js";
import { FIXTURE_SEED } from "./fixtures.js";
import { plan, prepareFixture, workloads } from "./workloads.js";

const BENCHMARK_OPTIONS = {
	time: 1_000,
	warmupTime: 250,
	iterations: 5,
	warmupIterations: 2,
} satisfies BenchCompareOptions;

const fixtures = workloads.map(({ topology, count }) =>
	prepareFixture(topology, count),
);
const metadata = {
	node: process.version,
	platform: process.platform,
	arch: process.arch,
	cpu: os.cpus()[0]?.model,
	logicalCpus: os.cpus().length,
	totalMemoryBytes: os.totalmem(),
	seed: FIXTURE_SEED,
	options: BENCHMARK_OPTIONS,
	workloads,
	afterPreflight: process.memoryUsage(),
};
console.info("[schema benchmark]", metadata);
mkdirSync("benchmark-results", { recursive: true });
writeFileSync(
	"benchmark-results/schema-environment.json",
	JSON.stringify(metadata, null, 2),
);
const benchmark = (name: string, fn: () => void): void => {
	test(name, async ({ bench }) => {
		await bench(name, fn).run(BENCHMARK_OPTIONS);
	});
};

for (const fixture of fixtures) {
	describe(`${fixture.topology} schema (${fixture.count} tables)`, () => {
		benchmark("buildSchema", () => {
			const schema = buildSchema(fixture.input);
			if (schema.tables.length !== fixture.count) {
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

		for (const dialect of ["postgres", "mysql"] as const) {
			benchmark(`diffSchema:${dialect}`, () => {
				const result = plan(fixture.schema, dialect);
				if (result.refusals.length || result.statements.length === 0)
					throw new Error("Invalid migration plan");
			});
		}
		benchmark("end-to-end", () => {
			const schema = buildSchema(fixture.input);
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
