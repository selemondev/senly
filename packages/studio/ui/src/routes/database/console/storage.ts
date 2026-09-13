/**
 * Every touch of `Storage` the console makes, guarded in one place.
 *
 * An origin that refuses storage — Safari with cookies blocked, a private
 * window at quota, an enterprise policy — does not only refuse writes: it
 * throws `SecurityError` from `getItem` and from enumeration as well. The
 * console has four writers (the draft, the split height, the run trail, the
 * saved queries) and each of them runs somewhere an exception is fatal: a
 * render, or a debounced timer with no caller left to catch it.
 *
 * So the rule for all four is the same one the stores already followed: a
 * refusal is a value, not a throw. Callers that have somewhere to say it —
 * `historyStore.persisted()`, `SaveRefusal` — report it; callers that do
 * not, like the draft, keep the reader's text in memory and carry on.
 */

/** Absent and refused answer alike: there is no value to be had either way. */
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

/**
 * `false` when the origin refused. `setItem` is atomic, so a refused write
 * leaves whatever was already stored exactly as it was.
 */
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

/**
 * Erasing is the intent a *full* origin can always honour — but one that
 * denies the API outright refuses this too, so it is guarded like the rest.
 */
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
