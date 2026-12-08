import { createElement, type ReactNode } from "react";

import { IdCell } from "./cells";

export type ColumnKind =
	| "id"
	| "text"
	| "money"
	| "count"
	| "status"
	| "date"
	| "datetime";

export type ColumnPriority = 1 | 2 | 3 | 4;

export type DomainColumn<T> = {
	id: string;
	header: string;
	kind: ColumnKind;
	priority: ColumnPriority;
	cell: (row: T) => ReactNode;
	title?: (row: T) => string | undefined;
	className?: string;
	hideHeader?: boolean;
	hiddenByDefault?: boolean;
	required?: boolean;
	sortable?: boolean;
};

const COLUMN_SEPARATOR = ",";

export const defaultColumnIds = <T>(
	columns: ReadonlyArray<DomainColumn<T>>,
): string[] =>
	columns.flatMap((column) =>
		column.hiddenByDefault !== true || column.required === true
			? [column.id]
			: [],
	);

export const visibleColumnIds = <T>(
	columns: ReadonlyArray<DomainColumn<T>>,
	param: string | undefined,
): string[] => {
	if (param === undefined || param === "") return defaultColumnIds(columns);
	const wanted = new Set(param.split(COLUMN_SEPARATOR));
	if (!columns.some((column) => wanted.has(column.id))) {
		return defaultColumnIds(columns);
	}
	return columns.flatMap((column) =>
		wanted.has(column.id) || column.required === true ? [column.id] : [],
	);
};

export const resolveColumns = <T>(
	columns: ReadonlyArray<DomainColumn<T>>,
	param: string | undefined,
): ReadonlyArray<DomainColumn<T>> => {
	const visible = new Set(visibleColumnIds(columns, param));
	return columns.filter((column) => visible.has(column.id));
};

export const columnsParam = <T>(
	columns: ReadonlyArray<DomainColumn<T>>,
	visible: ReadonlySet<string>,
): string | undefined => {
	const chosen = columns.flatMap((column) =>
		visible.has(column.id) || column.required === true ? [column.id] : [],
	);
	const defaults = defaultColumnIds(columns);
	return chosen.length === defaults.length &&
		chosen.every((id, index) => id === defaults[index])
		? undefined
		: chosen.join(COLUMN_SEPARATOR);
};

export const SKELETON_ROWS_MAX = 18;

export const skeletonRowCount = (limit: number): number =>
	Math.max(1, Math.min(limit, SKELETON_ROWS_MAX));

export const columnAlign = (kind: ColumnKind): "start" | "end" =>
	kind === "money" || kind === "count" ? "end" : "start";

const KIND_CLASS: Record<ColumnKind, string | undefined> = {
	id: "domain-cell--mono",
	text: undefined,
	money: "domain-cell--amount",
	count: "domain-cell--amount",
	status: undefined,
	date: "domain-cell--time",
	datetime: "domain-cell--time",
};

export const cellClassName = (column: {
	kind: ColumnKind;
	className?: string | undefined;
}): string | undefined => {
	const classes = [KIND_CLASS[column.kind], column.className].filter(
		(value): value is string => value !== undefined && value !== "",
	);
	return classes.length === 0 ? undefined : classes.join(" ");
};

export const headerClassName = (kind: ColumnKind): string | undefined =>
	columnAlign(kind) === "end" ? "domain-cell--amount" : undefined;

export const idColumn = <T>(getId: (row: T) => string): DomainColumn<T> => ({
	id: "id",
	header: "ID",
	kind: "id",
	priority: 4,
	className: "domain-cell--muted domain-cell--id",
	cell: (row) => createElement(IdCell, { value: getId(row) }),
});
