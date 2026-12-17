import type { BuildSchemaInput } from "../src/engine/index.js";
import type { TableBuilder, TableExtraInput } from "../src/index.js";
import {
	and,
	column,
	definePlugin,
	defineTable,
	foreignKey,
	immutable,
	index,
	positive,
	unique,
} from "../src/index.js";

export const FIXTURE_SIZES = [
	{ name: "25-table", tables: 25 },
	{ name: "50-table", tables: 50 },
	{ name: "100-table", tables: 100 },
	{ name: "200-table", tables: 200 },
	{ name: "400-table", tables: 400 },
	{ name: "800-table", tables: 800 },
	{ name: "1,600-table", tables: 1_600 },
] as const;

export const createTables = (tableCount: number) => {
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

export const FIXTURE_SEED = 20261126;
export const TOPOLOGIES = [
	"sparse",
	"dense",
	"cycle",
	"composite",
	"plugins",
] as const;
export type Topology = (typeof TOPOLOGIES)[number] | "chain";

const linkTargets = (
	topology: Topology,
	i: number,
	count: number,
	state: number,
): number[] => {
	switch (topology) {
		case "dense":
			return Array.from({ length: i }, (_, j) => j);
		case "cycle":
			return [(i + count - 1) % count];
		case "sparse":
			return i > 0 && i % 4 === 0 ? [state % i] : [];
		default:
			return i === 0 ? [] : [i - 1];
	}
};

export const createFixture = (
	topology: Topology,
	count: number,
	seed = FIXTURE_SEED,
): BuildSchemaInput => {
	if (topology === "chain") return { tables: createTables(count) };
	if (topology === "plugins") {
		const [first, ...rest] = Object.entries(createTables(count));
		const plugins = [];
		for (let i = 0; i < rest.length; i += 10) {
			const batch = Object.fromEntries(rest.slice(i, i + 10));
			plugins.push(
				definePlugin({
					name: "batch_" + i,
					dependsOn: i === 0 ? [] : ["batch_" + (i - 10)],
					tables: () => batch,
				}),
			);
		}
		return { tables: Object.fromEntries([first!]), plugins };
	}
	const tables: Record<string, TableBuilder> = {};
	let state = seed;
	for (let i = 0; i < count; i++) {
		state = (Math.imul(1664525, state) + 1013904223) >>> 0;
		const name = "node_" + i;
		const targets = linkTargets(topology, i, count, state);
		const links = Object.fromEntries(
			targets.map((target) => [
				"link" + target,
				column.bigint("link_" + target),
			]),
		);
		tables[name] = defineTable(
			name,
			Object.assign(
				{
					id: column.id(),
					tenant: column.bigint("tenant").notNull(),
				},
				links,
			),
			(table) => {
				const extras: TableExtraInput[] = [];
				if (i % 10 === 0) extras.push(immutable());
				if (topology === "composite")
					extras.push(unique(name + "_scope").on(table.tenant, table.id));
				for (const target of targets) {
					const key = "node_" + target;
					const link = table["link" + target]!;
					const fk = foreignKey(name + "_to_" + target);
					extras.push(
						topology === "composite"
							? fk
									.columns(table.tenant, link)
									.references((schema) => [
										schema[key]!.tenant!,
										schema[key]!.id!,
									])
							: fk.columns(link).references((schema) => schema[key]!.id!),
					);
				}
				return extras;
			},
		);
	}
	return { tables };
};
