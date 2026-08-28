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

export const FIXTURE_SIZES = [
	{ name: "25-table", tables: 25 },
	{ name: "50-table", tables: 50 },
	{ name: "100-table", tables: 100 },
	{ name: "200-table", tables: 200 },
	{ name: "400-table", tables: 400 },
	{ name: "800-table", tables: 800 },
	{ name: "1,600-table", tables: 1_600 },
] as const;

export const createTables = (
	tableCount: number,
): Record<string, TableBuilder> => {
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
