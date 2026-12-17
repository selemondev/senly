import type {
	AnyColumnRef,
	ColumnIR,
	ExpressionIR,
	ExpressionValue,
} from "../engine/ir.js";

type PrimitiveForColumn<TColumn extends ColumnIR> =
	TColumn["type"] extends "integer"
		? number
		: TColumn["type"] extends "id" | "bigint"
			? bigint
			: TColumn["type"] extends "boolean"
				? boolean
				: TColumn["type"] extends "decimal"
					? string
					: TColumn["type"] extends "json"
						? never
						: string;

type OperandForColumn<TColumn extends ColumnIR> = ColumnIR extends TColumn
	? ExpressionValue | AnyColumnRef | ExpressionIR
	: PrimitiveForColumn<TColumn> | AnyColumnRef | ExpressionIR;

type OrderedColumn = ColumnIR & {
	type:
		| "id"
		| "integer"
		| "bigint"
		| "decimal"
		| "timestamp"
		| "timestamptz"
		| "date";
};

export const col = (name: string, table?: string): ExpressionIR => {
	const expression: Extract<ExpressionIR, { kind: "column" }> = {
		kind: "column",
		name,
	};
	if (table !== undefined) {
		expression.table = table;
	}
	return expression;
};
export const val = (value: ExpressionValue): ExpressionIR => ({
	kind: "value",
	value,
});

export const asExpression = (
	value: ExpressionValue | ExpressionIR | AnyColumnRef,
): ExpressionIR => {
	if (!(value instanceof Object)) return val(value);
	return value.kind === "column_ref" ? col(value.name, value.table) : value;
};

export function eq<TColumn extends ColumnIR>(
	left: AnyColumnRef<TColumn>,
	right: OperandForColumn<TColumn>,
): ExpressionIR;
export function eq(
	left: ExpressionValue | ExpressionIR,
	right: ExpressionValue | ExpressionIR | AnyColumnRef,
): ExpressionIR;
export function eq(
	left: ExpressionValue | ExpressionIR | AnyColumnRef,
	right: ExpressionValue | ExpressionIR | AnyColumnRef,
): ExpressionIR {
	return {
		kind: "binary",
		operator: "=",
		left: asExpression(left),
		right: asExpression(right),
	};
}

export function ne<TColumn extends ColumnIR>(
	left: AnyColumnRef<TColumn>,
	right: OperandForColumn<TColumn>,
): ExpressionIR;
export function ne(
	left: ExpressionValue | ExpressionIR,
	right: ExpressionValue | ExpressionIR | AnyColumnRef,
): ExpressionIR;
export function ne(
	left: ExpressionValue | ExpressionIR | AnyColumnRef,
	right: ExpressionValue | ExpressionIR | AnyColumnRef,
): ExpressionIR {
	return {
		kind: "binary",
		operator: "!=",
		left: asExpression(left),
		right: asExpression(right),
	};
}

export function gt<TColumn extends OrderedColumn>(
	left: AnyColumnRef<TColumn>,
	right: OperandForColumn<TColumn>,
): ExpressionIR;
export function gt(
	left: ExpressionValue | ExpressionIR,
	right: ExpressionValue | ExpressionIR | AnyColumnRef,
): ExpressionIR;
export function gt(
	left: ExpressionValue | ExpressionIR | AnyColumnRef,
	right: ExpressionValue | ExpressionIR | AnyColumnRef,
): ExpressionIR {
	return {
		kind: "binary",
		operator: ">",
		left: asExpression(left),
		right: asExpression(right),
	};
}

export function gte<TColumn extends OrderedColumn>(
	left: AnyColumnRef<TColumn>,
	right: OperandForColumn<TColumn>,
): ExpressionIR;
export function gte(
	left: ExpressionValue | ExpressionIR,
	right: ExpressionValue | ExpressionIR | AnyColumnRef,
): ExpressionIR;
export function gte(
	left: ExpressionValue | ExpressionIR | AnyColumnRef,
	right: ExpressionValue | ExpressionIR | AnyColumnRef,
): ExpressionIR {
	return {
		kind: "binary",
		operator: ">=",
		left: asExpression(left),
		right: asExpression(right),
	};
}

export function lt<TColumn extends OrderedColumn>(
	left: AnyColumnRef<TColumn>,
	right: OperandForColumn<TColumn>,
): ExpressionIR;
export function lt(
	left: ExpressionValue | ExpressionIR,
	right: ExpressionValue | ExpressionIR | AnyColumnRef,
): ExpressionIR;
export function lt(
	left: ExpressionValue | ExpressionIR | AnyColumnRef,
	right: ExpressionValue | ExpressionIR | AnyColumnRef,
): ExpressionIR {
	return {
		kind: "binary",
		operator: "<",
		left: asExpression(left),
		right: asExpression(right),
	};
}

export function lte<TColumn extends OrderedColumn>(
	left: AnyColumnRef<TColumn>,
	right: OperandForColumn<TColumn>,
): ExpressionIR;
export function lte(
	left: ExpressionValue | ExpressionIR,
	right: ExpressionValue | ExpressionIR | AnyColumnRef,
): ExpressionIR;
export function lte(
	left: ExpressionValue | ExpressionIR | AnyColumnRef,
	right: ExpressionValue | ExpressionIR | AnyColumnRef,
): ExpressionIR {
	return {
		kind: "binary",
		operator: "<=",
		left: asExpression(left),
		right: asExpression(right),
	};
}

export const and = (...expressions: ExpressionIR[]): ExpressionIR => ({
	kind: "logical",
	operator: "and",
	expressions,
});

export const or = (...expressions: ExpressionIR[]): ExpressionIR => ({
	kind: "logical",
	operator: "or",
	expressions,
});

export const not = (expression: ExpressionIR): ExpressionIR => ({
	kind: "not",
	expression,
});

export const isNull = (
	expression: ExpressionValue | ExpressionIR | AnyColumnRef,
): ExpressionIR => ({
	kind: "is_null",
	expression: asExpression(expression),
});

export const isNotNull = (
	expression: ExpressionValue | ExpressionIR | AnyColumnRef,
): ExpressionIR => ({
	kind: "is_not_null",
	expression: asExpression(expression),
});

export const inArray = (
	expression: ExpressionValue | ExpressionIR | AnyColumnRef,
	values: readonly ExpressionValue[],
): ExpressionIR => ({
	kind: "in",
	expression: asExpression(expression),
	values: [...values],
});

export const notInArray = (
	expression: ExpressionValue | ExpressionIR | AnyColumnRef,
	values: readonly ExpressionValue[],
): ExpressionIR => ({
	kind: "not_in",
	expression: asExpression(expression),
	values: [...values],
});

export const like = (
	expression: ExpressionValue | ExpressionIR | AnyColumnRef,
	pattern: string,
): ExpressionIR => ({
	kind: "like",
	expression: asExpression(expression),
	pattern,
});

export const matches = (
	expression: ExpressionValue | ExpressionIR | AnyColumnRef,
	pattern: string,
): ExpressionIR => ({
	kind: "matches",
	expression: asExpression(expression),
	pattern,
});
