/* Storage can throw even on reads, and callers run in renders or timers, so refusals return values instead. */

/** Null when the key is absent or storage refused. */
export const readStored = (
	storage: Pick<Storage, "getItem">,
	key: string,
): string | null => {
	try {
		return storage.getItem(key);
	} catch {
		return null;
	}
};

/** False when storage refused; the stored value is then left unchanged. */
export const writeStored = (
	storage: Pick<Storage, "setItem">,
	key: string,
	value: string,
): boolean => {
	try {
		storage.setItem(key, value);
		return true;
	} catch {
		return false;
	}
};

export const removeStored = (
	storage: Pick<Storage, "removeItem">,
	key: string,
): boolean => {
	try {
		storage.removeItem(key);
		return true;
	} catch {
		return false;
	}
};
