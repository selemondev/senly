import { useState } from "react";

const storageKey = (list: string): string => `senly-studio.columns.${list}`;

export type ListColumns = {
	value: string | undefined;
	onChange: (columns: string | undefined) => void;
};

export const readStoredColumns = (
	storage: Pick<Storage, "getItem">,
	list: string,
): string | undefined => storage.getItem(storageKey(list)) ?? undefined;

export const writeStoredColumns = (
	storage: Pick<Storage, "setItem" | "removeItem">,
	list: string,
	columns: string | undefined,
): void => {
	if (columns === undefined) storage.removeItem(storageKey(list));
	else storage.setItem(storageKey(list), columns);
};

export const useListColumns = (
	list: string,
	param: string | undefined,
	onParam: (columns: string | undefined) => void,
): ListColumns => {
	const [stored, setStored] = useState(() =>
		readStoredColumns(window.localStorage, list),
	);
	return {
		value: param ?? stored,
		onChange: (columns) => {
			writeStoredColumns(window.localStorage, list, columns);
			setStored(columns);
			onParam(columns);
		},
	};
};
