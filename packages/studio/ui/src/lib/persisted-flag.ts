import { useEffect, useState } from "react";
import type { Dispatch, SetStateAction } from "react";

export const RAIL_OPEN_KEY = "senly-studio.rail-open";
export const TABLE_LIST_COLLAPSED_KEY = "senly-studio.db-table-list-collapsed";

export const readPersistedFlag = (
	storage: Pick<Storage, "getItem">,
	key: string,
	fallback: boolean,
): boolean => {
	const stored = storage.getItem(key);
	if (stored === "true") return true;
	if (stored === "false") return false;
	return fallback;
};

export const usePersistedFlag = (
	key: string,
	fallback: boolean,
): [boolean, Dispatch<SetStateAction<boolean>>] => {
	const [value, setValue] = useState(() =>
		readPersistedFlag(window.localStorage, key, fallback),
	);
	useEffect(() => {
		window.localStorage.setItem(key, String(value));
	}, [key, value]);
	return [value, setValue];
};
