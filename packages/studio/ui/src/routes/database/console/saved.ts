/* Saved queries are scoped per app like history, because a saved query names that app's tables. */
import * as z from "zod";

import { readStored, writeStored } from "./storage";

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

/** Validates each row, so a payload from another build or a devtools edit costs only its bad rows. */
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

/** Collapses whitespace so two names that read the same are the same name. */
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
 * A new name is refused when the store is full, since saved queries are the reader's work and never evicted.
 * Empty or overlong names are refused, not repaired, so a save never vanishes on reload or overwrites a neighbour.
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

	// Keep the existing id, creation date and first capitalisation; only the SQL and clock change.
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

export const createSavedStore = (input: {
	storage: Storage;
	scope: string;
}): SavedStore => {
	const key = savedKey(input.scope);
	let list = parseSaved(readStored(input.storage, key)).sort(byNewest);

	return {
		list: () => list,
		save: (entry) => {
			const result = upsertSaved(list, entry);
			if (result.refused !== null) return result;
			list = result.list;
			// Nothing here may be evicted, so a refused write reports `unwritable` and the entry stays in memory.
			return writeStored(input.storage, key, JSON.stringify(list))
				? result
				: { ...result, refused: "unwritable" };
		},
		remove: (id) => {
			list = list.filter((row) => row.id !== id);
			writeStored(input.storage, key, JSON.stringify(list));
			return list;
		},
	};
};
