import {
	buildSchema,
	diffSchema,
	generateSQL,
	generateTriggers,
	type Dialect,
	type SchemaIR,
} from "../src/engine/index.js";
import {
	createFixture,
	FIXTURE_SIZES,
	TOPOLOGIES,
	type Topology,
} from "./fixtures.js";

export const workloads = [
	...FIXTURE_SIZES.map(({ tables }) => ({
		topology: "chain" as const,
		count: tables,
	})),
	...TOPOLOGIES.flatMap((topology) =>
		(topology === "dense" ? [8, 16, 24, 32] : [25, 50, 100, 200]).map(
			(count) => ({ topology, count }),
		),
	),
];

export const plan = (schema: SchemaIR, dialect: Dialect) =>
	diffSchema({
		schema,
		dialect,
		live: { dialect, schema: "bench", tables: [], enums: [] },
	});

const checkStatements = (
	sql: readonly string[],
	schema: SchemaIR,
	guards: readonly string[],
) => {
	const created = new Set(
		sql.flatMap(
			(statement) => /^create table ["`](\w+)["`]/.exec(statement)?.[1] ?? [],
		),
	);
	const constraints = new Set(
		sql.flatMap(
			(statement) =>
				/add constraint ["`](\w+)["`] foreign key/.exec(statement)?.[1] ?? [],
		),
	);
	const triggers = new Set(
		guards.flatMap(
			(statement) => /^create trigger ["`](\w+)["`]/.exec(statement)?.[1] ?? [],
		),
	);
	for (const table of schema.tables) {
		if (!created.has(table.name))
			throw new Error("Missing table " + table.name);
		for (const key of table.foreignKeys)
			if (!constraints.has(key.name))
				throw new Error("Missing foreign key " + key.name);
		if (table.mutationGuard)
			for (const action of ["update", "delete"]) {
				if (!triggers.has("senly_guard_" + table.name + "_" + action))
					throw new Error("Missing guard for " + table.name);
			}
	}
};

const edgeCount = (topology: Topology, count: number) => {
	switch (topology) {
		case "dense":
			return (count * (count - 1)) / 2;
		case "cycle":
			return count;
		case "sparse":
			return Math.floor((count - 1) / 4);
		default:
			return count - 1;
	}
};

export const prepareFixture = (topology: Topology, count: number) => {
	const input = createFixture(topology, count);
	const schema = buildSchema(input);
	const edges = schema.tables.flatMap((table) => table.foreignKeys);
	const owners = new Set(
		schema.tables.flatMap((table) =>
			table.owner?.kind === "plugin" ? [table.owner.name] : [],
		),
	);
	if (
		schema.tables.length !== count ||
		edges.length !== edgeCount(topology, count) ||
		schema.tables.filter((table) => table.mutationGuard).length !==
			Math.ceil(count / 10) ||
		(topology === "plugins" && owners.size !== Math.ceil((count - 1) / 10)) ||
		(topology === "composite" &&
			edges.some((edge) => edge.columns.length !== 2))
	)
		throw new Error("Invalid fixture " + topology + " " + count);
	for (const dialect of ["postgres", "mysql"] as const) {
		const sql = generateSQL({ dialect, schema }).sql;
		const guards = generateTriggers({ dialect, schema }).sql;
		checkStatements(sql, schema, guards);
		const migration = plan(schema, dialect);
		if (migration.refusals.length || migration.upToDate)
			throw new Error("Unexpected migration plan for " + topology);
		const planned = migration.statements.map((statement) => statement.sql);
		checkStatements(planned, schema, planned);
	}
	return { input, schema, count, topology };
};
