import type {
	AnyColumnRef,
	ColumnInput,
	ColumnIR,
	ColumnRef,
	ExpressionIR,
	ExpressionValue,
	LooseSchemaTables,
	MutationGuardIR,
	NormalizeColumnInputs,
	SchemaContext,
	SchemaTableInput,
	TableBuilder,
	TableExtraInput,
	TableExtraIR,
	TableIR,
	TableRef,
} from "../engine/ir.js";
import { immutableSnapshot } from "../internal/snapshot.js";
import { toColumnIR } from "./column.js";
import {
	eq,
	gt,
	gte,
	inArray,
	isNotNull,
	isNull,
	like,
	lt,
	lte,
	matches,
	ne,
	notInArray,
} from "./expressions.js";

export const makeTableRef = <
	TColumns extends Record<string, ColumnIR>,
	TSchemaContext = unknown,
>(
	columns: TColumns,
	tableName?: string,
): TableRef<TColumns, TSchemaContext> => {
	// SAFETY: Every enumerable key of `columns` is populated below with its `ColumnRef` before returning `tableRef`.
	const tableRef = {} as TableRef<TColumns, TSchemaContext>;
	// SAFETY: `Object.keys(columns)` returns the own enumerable string keys of `columns`.
	for (const key of Object.keys(columns) as Extract<keyof TColumns, string>[]) {
		tableRef[key] = makeColumnRef<
			TColumns[typeof key],
			TSchemaContext,
			typeof key
		>(columns[key], key, tableName);
	}
	return tableRef;
};

const makeColumnRef = <
	TColumn extends ColumnIR,
	TSchemaContext = unknown,
	TPropertyName extends string = string,
>(
	column: TColumn,
	propertyName: TPropertyName,
	tableName?: string,
): ColumnRef<TColumn, TSchemaContext> & { propertyName: TPropertyName } => {
	const expressionRef: AnyColumnRef<TColumn, TSchemaContext> & {
		propertyName: TPropertyName;
	} = {
		kind: "column_ref",
		table: tableName,
		name: column.name,
		propertyName,
		isNull: () => isNull(expressionRef),
		isNotNull: () => isNotNull(expressionRef),
	};
	const binary =
		(
			fn: (
				left: AnyColumnRef,
				right: ExpressionValue | AnyColumnRef | ExpressionIR,
			) => ExpressionIR,
		) =>
		(value: ExpressionValue | AnyColumnRef | ExpressionIR) =>
			fn(expressionRef, value);
	Object.assign(expressionRef, {
		eq: binary(eq),
		ne: binary(ne),
		gt: binary(gt),
		gte: binary(gte),
		lt: binary(lt),
		lte: binary(lte),
		in: (values: readonly ExpressionValue[]) => inArray(expressionRef, values),
		notIn: (values: readonly ExpressionValue[]) =>
			notInArray(expressionRef, values),
		like: (value: string) => like(expressionRef, value),
		matches: (value: string) => matches(expressionRef, value),
	});
	// SAFETY: All `ColumnRef` runtime methods were assigned onto `expressionRef` above, and `BroadColumnRef` is contravariantly compatible with every `ConcreteColumnRef<TColumn>`.
	return expressionRef as ColumnRef<TColumn, TSchemaContext> & {
		propertyName: TPropertyName;
	};
};

const splitExtras = (extras: TableExtraIR[]) => ({
	indexes: extras.filter(
		(extra): extra is TableIR["indexes"][number] => extra.kind === "index",
	),
	uniques: extras.filter(
		(extra): extra is TableIR["uniques"][number] => extra.kind === "unique",
	),
	foreignKeys: extras.filter(
		(extra): extra is TableIR["foreignKeys"][number] =>
			extra.kind === "foreign_key",
	),
	checks: extras.filter(
		(extra): extra is TableIR["checks"][number] => extra.kind === "check",
	),
	mutationGuards: extras.filter(
		(extra): extra is MutationGuardIR => extra.kind === "mutation_guard",
	),
});

const toExtraIR = (
	extra: TableExtraInput,
	tableRef?: TableRef<Record<string, ColumnIR>, unknown>,
): TableExtraIR => {
	if ("$irForTable" in extra) {
		if (!tableRef) {
			throw new Error("deferred_table_extra_requires_table_ref");
		}
		return extra.$irForTable(tableRef);
	}
	return "$ir" in extra ? extra.$ir() : extra;
};

const withExtraPropertyName = (
	propertyName: string,
	extra: TableExtraInput,
	tableRef?: TableRef<Record<string, ColumnIR>, unknown>,
): TableExtraIR => {
	const ir = toExtraIR(extra, tableRef);
	return { ...ir, propertyName: ir.propertyName ?? propertyName };
};

export type NormalizeColumns<
	TColumnsInput extends Record<string, ColumnInput>,
> = NormalizeColumnInputs<TColumnsInput>;

/** Defines one table; cross-table references are resolved and validated at compile time. */
export const defineTable = <
	TColumnsInput extends Record<string, ColumnInput>,
	TSchemaTables extends Record<string, SchemaTableInput> = LooseSchemaTables,
>(
	name: string,
	columns: TColumnsInput,
	extras?: (
		table: TableRef<
			NormalizeColumns<TColumnsInput>,
			SchemaContext<TSchemaTables>
		>,
	) => Record<string, TableExtraInput> | TableExtraInput[],
): TableBuilder<NormalizeColumns<TColumnsInput>> => {
	// SAFETY: Every property from `columns` is normalized and assigned below before `normalizedColumns` is read.
	const normalizedColumns = Object.create(
		null,
	) as NormalizeColumns<TColumnsInput>;
	for (const [propertyName, column] of Object.entries(columns)) {
		const source = toColumnIR(column);
		const normalized: ColumnIR = { ...source };
		if (source.array) {
			normalized.array = { ...source.array };
		}
		if (source.enumValues) {
			normalized.enumValues = [...source.enumValues];
		}
		if (source.metadata) {
			normalized.metadata = { ...source.metadata };
		}
		// SAFETY: `propertyName` is an own key of `columns`, and `normalized` is a shallow clone of `toColumnIR(columns[propertyName])`.
		normalizedColumns[propertyName as keyof NormalizeColumns<TColumnsInput>] =
			normalized as NormalizeColumns<TColumnsInput>[keyof NormalizeColumns<TColumnsInput>];
	}

	const tableRef = makeTableRef<
		NormalizeColumns<TColumnsInput>,
		SchemaContext<TSchemaTables>
	>(normalizedColumns, name);
	const rawExtras = extras?.(tableRef);
	if (
		rawExtras !== undefined &&
		!Array.isArray(rawExtras) &&
		(rawExtras === null ||
			Object.prototype.toString.call(rawExtras) !== "[object Object]" ||
			(Object.getPrototypeOf(rawExtras) !== Object.prototype &&
				Object.getPrototypeOf(rawExtras) !== null))
	) {
		throw new Error(
			`invalid_table_extras_result:${name} — a table extras callback must return an array or a plain object`,
		);
	}
	// SAFETY: `tableRef` exposes `ColumnRef`s for every column of this table; deferred extras accept the erased table reference shape.
	const erasedTableRef = tableRef as TableRef<
		Record<string, ColumnIR>,
		unknown
	>;
	const extraList = Array.isArray(rawExtras)
		? rawExtras.map((extra) => toExtraIR(extra, erasedTableRef))
		: Object.entries(rawExtras ?? {}).map(([propertyName, extra]) =>
				withExtraPropertyName(propertyName, extra, erasedTableRef),
			);
	const split = splitExtras(extraList);
	const columnIndexes = Object.entries(normalizedColumns)
		.filter(([, column]) => column.indexed)
		.map(([propertyName, column]) => ({
			kind: "index" as const,
			name: `${name}_${column.name}_idx`,
			columns: [makeColumnRef(column, propertyName, name)],
		}));
	if (split.mutationGuards.length > 1) {
		throw new Error(
			`table_defines_multiple_mutation_guards:${name} — a table may declare at most one mutation guard (immutable/undeletable/freezeWhen)`,
		);
	}
	const mutationGuard: MutationGuardIR | undefined = split.mutationGuards[0];
	const table: TableIR<NormalizeColumns<TColumnsInput>> = {
		kind: "table",
		name,
		columns: normalizedColumns,
		indexes: [...columnIndexes, ...split.indexes],
		uniques: [...split.uniques],
		foreignKeys: [...split.foreignKeys],
		checks: [...split.checks],
	};
	if (mutationGuard !== undefined) {
		table.mutationGuard = mutationGuard;
	}

	return tableFromIR(table);
};

export const tableFromIR = <TColumns extends Record<string, ColumnIR>>(
	table: TableIR<TColumns>,
): TableBuilder<TColumns> => {
	const snapshot = immutableSnapshot(table);
	const tableBuilder: TableBuilder<TColumns> = {
		...snapshot,
		$ir: () => snapshot,
	};
	return immutableSnapshot(tableBuilder);
};
