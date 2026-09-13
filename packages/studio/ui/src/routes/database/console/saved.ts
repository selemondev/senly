/**
 * Queries the reader named and meant to keep.
 *
 * Deliberately four fields. data-peek's `SavedQuery` carries folders, tags,
 * pins, usage counts, `lastUsedAt`, descriptions and a per-connection default,
 * plus a separate snippet type with template placeholders. All cut: hierarchy
 * and a second taxonomy over a list that fits on one screen, an ordering
 * `updatedAt` already gives, telemetry nothing reads, and a template language
 * that is a feature rather than a field. Name, SQL, and when — that is what a
 * picker needs to find a query again.
 *
 * Scoped per connector like history, for the reason that makes them useful:
 * a saved query names *this* app's tables.
 */
import * as z from "zod";

export const SAVED_MAX_ENTRIES = 200;
export const SAVED_NAME_MAX_CHARS = 80;
export const SAVED_KEY_PREFIX = "senly-studio.sql-saved.";

export const savedKey = (scope: string): string =>
	`${SAVED_KEY_PREFIX}${scope}`;

export const savedQuerySchema = z.object({
	id: z.string().min(1),
	name: z.string().min(1).max(SAVED_NAME_MAX_CHARS),
	sql: z.string().min(1),
	/** Epoch ms, so the entry survives JSON without a revive step. */
	createdAt: z.number().int().nonnegative(),
	updatedAt: z.number().int().nonnegative(),
});

export type SavedQuery = z.infer<typeof savedQuerySchema>;

/**
 * Parse at the boundary: `JSON.parse` answers `any`, and a payload another
 * build (or a devtools edit) wrote is not ours to trust. One bad row costs
 * that row, not the whole list.
 */
export const parseSaved = (raw: string | null): SavedQuery[] => {
	if (raw === null) return [];
	const decoded = ((): unknown => {
		try {
			return JSON.parse(raw);
		} catch {
			return null;
		}
	})();
	const rows = z.array(z.unknown()).safeParse(decoded);
	if (!rows.success) return [];
	return rows.data.flatMap((row) => {
		const parsed = savedQuerySchema.safeParse(row);
		return parsed.success ? [parsed.data] : [];
	});
};

/** Two names that read the same are the same name. */
export const normalizeName = (name: string): string =>
	name.replace(/\s+/g, " ").trim();

/** Why nothing was saved; `null` when it was. */
export type SaveRefusal = "unnamed" | "overlong" | "full" | "unwritable";

export type SaveResult = {
	list: SavedQuery[];
	saved: SavedQuery | null;
	refused: SaveRefusal | null;
};

const byNewest = (left: SavedQuery, right: SavedQuery): number =>
	right.updatedAt - left.updatedAt;

/**
 * Saving over an existing name updates it; a new name is refused once the
 * store is full. History evicts because its oldest rows are its least
 * valuable; a saved query is the reader's own work, and deleting authored
 * work to make room for authored work is not a trade a tool gets to make.
 *
 * A name that collapses to nothing, or that runs past the cap, is refused
 * rather than repaired. Both would otherwise produce a row `savedQuerySchema`
 * rejects on the next load — a save that reports success and is gone after a
 * reload — and truncating at 80 would silently overwrite whichever query
 * shares the first 80 characters.
 */
export const upsertSaved = (
	list: SavedQuery[],
	input: { id: string; name: string; sql: string; at: number },
): SaveResult => {
	const name = normalizeName(input.name);
	if (name === "") return { list, saved: null, refused: "unnamed" };
	if (name.length > SAVED_NAME_MAX_CHARS) {
		return { list, saved: null, refused: "overlong" };
	}

	const needle = name.toLowerCase();
	const existing = list.find((row) => row.name.toLowerCase() === needle);

	if (existing === undefined) {
		if (list.length >= SAVED_MAX_ENTRIES) {
			return { list, saved: null, refused: "full" };
		}
		const created: SavedQuery = {
			id: input.id,
			name,
			sql: input.sql,
			createdAt: input.at,
			updatedAt: input.at,
		};
		return {
			list: [created, ...list].sort(byNewest),
			saved: created,
			refused: null,
		};
	}

	// The identity, the creation date and the first save's capitalisation
	// belong to the entry that already exists; only the body and the clock move.
	const updated: SavedQuery = {
		...existing,
		sql: input.sql,
		updatedAt: input.at,
	};
	return {
		list: list
			.map((row) => (row.id === existing.id ? updated : row))
			.sort(byNewest),
		saved: updated,
		refused: null,
	};
};

// Filtering lives in the picker dialog, over the rows it was handed; there is
// no second matcher here for a store that has no opinion about search.

export type SavedStore = {
	list(): SavedQuery[];
	save(input: {
		id: string;
		name: string;
		sql: string;
		at: number;
	}): SaveResult;
	remove(id: string): SavedQuery[];
};

/** Locked-down browsers throw from `getItem` itself, not only from writes. */
const readRaw = (storage: Storage, key: string): string | null => {
	try {
		return storage.getItem(key);
	} catch {
		return null;
	}
};

/**
 * No quota ladder here, and no cross-scope eviction: there is nothing this
 * store may throw away on its own. A write that will not land is reported as
 * `unwritable` and the entry stays in memory, so the reader can copy their
 * query out rather than discover later that it was never there.
 */
const write = (storage: Storage, key: string, list: SavedQuery[]): boolean => {
	try {
		storage.setItem(key, JSON.stringify(list));
		return true;
	} catch {
		return false;
	}
};

export const createSavedStore = (input: {
	storage: Storage;
	scope: string;
}): SavedStore => {
	const key = savedKey(input.scope);
	let list = parseSaved(readRaw(input.storage, key)).sort(byNewest);

	return {
		list: () => list,
		save: (entry) => {
			const result = upsertSaved(list, entry);
			if (result.refused !== null) return result;
			list = result.list;
			return write(input.storage, key, list)
				? result
				: { ...result, refused: "unwritable" };
		},
		remove: (id) => {
			list = list.filter((row) => row.id !== id);
			write(input.storage, key, list);
			return list;
		},
	};
};
