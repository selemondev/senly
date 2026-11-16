import type { DomainColumn } from "./domain-columns";
import { idColumn } from "./domain-columns";

export type RelatedColumn<T> = DomainColumn<T> & { sortKey?: string };

export const withSortKeys = <T>(
	columns: ReadonlyArray<DomainColumn<T>>,
	keys: Readonly<Record<string, string>>,
): RelatedColumn<T>[] =>
	columns.map((column) => {
		const sortKey = keys[column.id];
		return sortKey === undefined ? column : { ...column, sortKey };
	});

export const withIdColumn = <T>(
	columns: ReadonlyArray<RelatedColumn<T>>,
	getId: (row: T) => string,
	hiddenByDefault = true,
): RelatedColumn<T>[] =>
	columns.some((column) => column.id === "id")
		? [...columns]
		: [...columns, { ...idColumn(getId), hiddenByDefault }];
