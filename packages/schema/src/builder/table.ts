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
): TableRef<TColumns, TSchemaContext> =>
	Object.fromEntries(
		Object.entries(columns).map(([key, column]) => [
			key,
			makeColumnRef(column, key, tableName),
		]),
	) as unknown as TableRef<TColumns, TSchemaContext>;

const makeColumnRef = <TColumn extends ColumnIR, TSchemaContext = unknown>(
	column: TColumn,
	propertyName: string,
	tableName?: string,
): ColumnRef<TColumn, TSchemaContext> => {
	const ref = {
		kind: "column_ref",
		table: tableName,
		name: column.name,
		propertyName,
	} as ColumnRef<TColumn, TSchemaContext>;
	const expressionRef = ref as AnyColumnRef;
	const binary =
		(
			fn: (
				left: AnyColumnRef,
				right: ExpressionValue | AnyColumnRef | ExpressionIR,
			) => ExpressionIR,
		) =>
		(value: ExpressionValue | AnyColumnRef | ExpressionIR) =>
			fn(expressionRef, value);
	return Object.assign(ref, {
		eq: binary(eq),
		ne: binary(ne),
		gt: binary(gt),
		gte: binary(gte),
		lt: binary(lt),
		lte: binary(lte),
		isNull: () => isNull(expressionRef),
		isNotNull: () => isNotNull(expressionRef),
		in: (values: readonly ExpressionValue[]) => inArray(expressionRef, values),
		notIn: (values: readonly ExpressionValue[]) =>
			notInArray(expressionRef, values),
		like: (value: string) => like(expressionRef, value),
		matches: (value: string) => matches(expressionRef, value),
	});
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

/**
 * Define one table from property-keyed columns. The extras callback receives
 * typed column references for constraints. Compilation performs cross-table
 * resolution and validation.
 */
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
	const normalizedColumns = Object.create(
		null,
	) as NormalizeColumns<TColumnsInput>;
	for (const [propertyName, column] of Object.entries(columns)) {
		const source = toColumnIR(column);
		normalizedColumns[propertyName as keyof NormalizeColumns<TColumnsInput>] = {
			...source,
			...(source.array ? { array: { ...source.array } } : {}),
			...(source.enumValues ? { enumValues: [...source.enumValues] } : {}),
			...(source.metadata ? { metadata: { ...source.metadata } } : {}),
		} as NormalizeColumns<TColumnsInput>[keyof NormalizeColumns<TColumnsInput>];
	}

	const tableRef = makeTableRef<
		NormalizeColumns<TColumnsInput>,
		SchemaContext<TSchemaTables>
	>(normalizedColumns, name);
	const rawExtras = extras?.(tableRef);
	if (
		rawExtras !== undefined &&
		!Array.isArray(rawExtras) &&
		(typeof rawExtras !== "object" ||
			rawExtras === null ||
			(Object.getPrototypeOf(rawExtras) !== Object.prototype &&
				Object.getPrototypeOf(rawExtras) !== null))
	) {
		throw new Error(
			`invalid_table_extras_result:${name} — a table extras callback must return an array or a plain object`,
		);
	}
	const extraList = Array.isArray(rawExtras)
		? rawExtras.map((extra) =>
				toExtraIR(
					extra,
					tableRef as TableRef<Record<string, ColumnIR>, unknown>,
				),
			)
		: Object.entries(rawExtras ?? {}).map(([propertyName, extra]) =>
				withExtraPropertyName(
					propertyName,
					extra,
					tableRef as TableRef<Record<string, ColumnIR>, unknown>,
				),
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
		...(mutationGuard ? { mutationGuard } : {}),
	};

	return immutableSnapshot({
		...table,
		$ir: () => immutableSnapshot(table),
	}) as TableBuilder<NormalizeColumns<TColumnsInput>>;
};
