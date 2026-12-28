import {
	check,
	column,
	defineTable,
	immutable,
	makeTableRef,
	tableFromIR,
} from "@senly/schema";
import type { ForeignKeyIR, TableIR, TableBuilder } from "@senly/schema/engine";
import { CURRENCY_REGISTRY_2026_12_27 } from "@senly/shared";

const currencies = defineTable(
	"currencies",
	{
		code: column.string("code", { length: 3 }).primaryKey(),
		exponent: column.integer("exponent").notNull(),
		active: column.boolean("active").notNull(),
	},
	(table) => ({
		codeFormat: check(
			"currencies_code_check",
			table.code.matches("^[A-Z]{3}$"),
		),
		precision: check(
			"currencies_exponent_check",
			table.exponent.in([0, 1, 2, 3, 4]),
		),
		readOnly: immutable({ allowInsert: false }),
	}),
);

export const currencySchema = tableFromIR({
	...currencies.$ir(),
	initialRows: CURRENCY_REGISTRY_2026_12_27.rows,
});

export const withCurrencyReferences = (
	table: TableIR,
): TableBuilder | undefined => {
	const references: ForeignKeyIR[] = [];
	for (const column of Object.values(makeTableRef(table.columns, table.name))) {
		if (column.name !== "currency" && column.name !== "settled_currency")
			continue;
		references.push({
			kind: "foreign_key",
			name: `${table.name}_${column.name}_registry_fk`,
			columns: [column],
			references: { table: currencySchema.name, columns: ["code"] },
			onDelete: "restrict",
			onUpdate: "restrict",
		});
	}
	if (!references.length) return;
	return tableFromIR({
		...table,
		foreignKeys: [...table.foreignKeys, ...references],
	});
};
