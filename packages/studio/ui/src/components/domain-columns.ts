import type { ReactNode } from "react";

/** What a column holds; alignment, mono and the skeleton bar follow from it. */
export type ColumnKind =
	| "id"
	| "text"
	| "money"
	| "count"
	| "status"
	| "date"
	| "datetime";

/** 1 always shows; 3 hides below a 56rem table, 2 below 40rem. */
export type ColumnPriority = 1 | 2 | 3;

export type DomainColumn<T> = {
	id: string;
	header: string;
	kind: ColumnKind;
	priority: ColumnPriority;
	cell: (row: T) => ReactNode;
	title?: (row: T) => string | undefined;
	/** Role classes for this column's cells, e.g. `domain-cell--muted`. */
	className?: string;
	/** The header names the column for screen readers only (row actions). */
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

/** The `td` class for a column: its kind's role, then its own. */
export const cellClassName = (column: {
	kind: ColumnKind;
	className?: string | undefined;
}): string | undefined => {
	const classes = [KIND_CLASS[column.kind], column.className].filter(
		(value): value is string => value !== undefined && value !== "",
	);
	return classes.length === 0 ? undefined : classes.join(" ");
};

/**
 * The `th` class for a column: alignment only. A header is a label, so it
 * takes neither the mono face nor the muted time colour of its cells.
 */
export const headerClassName = (kind: ColumnKind): string | undefined =>
	columnAlign(kind) === "end" ? "domain-cell--amount" : undefined;
