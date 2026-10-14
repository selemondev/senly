import { createElement, type ReactNode } from "react";

import { shortId } from "../lib/domain-format";

export type ColumnKind =
	| "id"
	| "text"
	| "money"
	| "count"
	| "status"
	| "date"
	| "datetime";

/** 1 always shows; 3 hides below a 64rem table, 2 below 40rem. */
export type ColumnPriority = 1 | 2 | 3;

export type DomainColumn<T> = {
	id: string;
	header: string;
	kind: ColumnKind;
	priority: ColumnPriority;
	cell: (row: T) => ReactNode;
	title?: (row: T) => string | undefined;
	className?: string;
	hideHeader?: boolean;
};

/** A compact screenful at 1440×900: (719 − 32) / 36. */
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

/** A header is a label, so it takes the alignment class only, never its cells' mono face or muted colour. */
export const headerClassName = (kind: ColumnKind): string | undefined =>
	columnAlign(kind) === "end" ? "domain-cell--amount" : undefined;

/** Every list leads with the record's id: short form in the cell, the full id in `title`, always shown. */
export const idColumn = <T>(getId: (row: T) => string): DomainColumn<T> => ({
	id: "id",
	header: "ID",
	kind: "id",
	priority: 1,
	className: "domain-cell--muted domain-cell--id",
	title: getId,
	cell: (row) =>
		createElement("span", { translate: "no" }, shortId(getId(row))),
});
