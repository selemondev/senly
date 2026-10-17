import { describe, expect, it } from "vitest";

import {
	createSavedStore,
	normalizeName,
	savedKey,
	SAVED_MAX_ENTRIES,
	SAVED_NAME_MAX_CHARS,
	upsertSaved,
} from "../src/routes/database/console/saved";
import type { SavedQuery } from "../src/routes/database/console/saved";

type FakeStorage = Storage & { limit: number };

const fakeStorage = (): FakeStorage => {
	const entries = new Map<string, string>();
	const storage = {
		limit: Number.POSITIVE_INFINITY,
		get length() {
			return entries.size;
		},
		clear: () => entries.clear(),
		getItem: (key: string) => entries.get(key) ?? null,
		key: (index: number) => Array.from(entries.keys())[index] ?? null,
		removeItem: (key: string) => {
			entries.delete(key);
		},
		setItem: (key: string, value: string) => {
			let used = value.length;
			for (const [name, held] of entries) {
				if (name !== key) used += held.length;
			}
			if (used > storage.limit) {
				throw new DOMException("quota", "QuotaExceededError");
			}
			entries.set(key, value);
		},
	};
	return storage;
};

const SCOPE = "development:senly-fixture";
const OTHER = "development:other-app";

const saved = (over: Partial<SavedQuery> = {}): SavedQuery => ({
	id: "q-1",
	name: "Recent customers",
	sql: "select * from customers order by created_at desc limit 20",
	createdAt: 1_757_000_000_000,
	updatedAt: 1_757_000_000_000,
	...over,
});

describe("saved queries", () => {
	it("saves a query and finds it after a reload", () => {
		const storage = fakeStorage();
		createSavedStore({ storage, scope: SCOPE }).save({
			id: "q-1",
			name: "Recent customers",
			sql: "select 1",
			at: 1_757_000_000_000,
		});

		const reloaded = createSavedStore({ storage, scope: SCOPE }).list();

		expect(reloaded).toHaveLength(1);
		expect(reloaded[0]).toMatchObject({
			id: "q-1",
			name: "Recent customers",
			sql: "select 1",
		});
	});

	it("updates the sql and the timestamp when the same name is saved again", () => {
		const store = createSavedStore({ storage: fakeStorage(), scope: SCOPE });
		store.save({ id: "q-1", name: "Totals", sql: "select 1", at: 1_000 });

		const result = store.save({
			id: "q-2",
			name: "Totals",
			sql: "select 2",
			at: 2_000,
		});

		expect(result.refused).toBeNull();
		expect(result.list).toHaveLength(1);
		expect(result.list[0]).toMatchObject({
			id: "q-1",
			sql: "select 2",
			createdAt: 1_000,
			updatedAt: 2_000,
		});
	});

	it("treats names that differ only in case and spacing as the same name", () => {
		expect(normalizeName("  Monthly   Totals ")).toBe("Monthly Totals");

		const store = createSavedStore({ storage: fakeStorage(), scope: SCOPE });
		store.save({ id: "q-1", name: "Monthly Totals", sql: "select 1", at: 1 });
		const result = store.save({
			id: "q-2",
			name: "  monthly   totals ",
			sql: "select 2",
			at: 2,
		});

		expect(result.list).toHaveLength(1);
		expect(result.list[0]?.sql).toBe("select 2");
		expect(result.list[0]?.name).toBe("Monthly Totals");
	});

	it("refuses a name that is empty once its spacing is collapsed", () => {
		const storage = fakeStorage();
		const store = createSavedStore({ storage, scope: SCOPE });

		const result = store.save({
			id: "q-1",
			name: " \t\n ",
			sql: "select 1",
			at: 1,
		});

		expect(result.refused).toBe("unnamed");
		expect(result.saved).toBeNull();
		expect(store.list()).toEqual([]);
		expect(storage.getItem(savedKey(SCOPE))).toBeNull();
	});

	it("saves a name at the cap and refuses one past it", () => {
		const store = createSavedStore({ storage: fakeStorage(), scope: SCOPE });

		const atCap = store.save({
			id: "q-1",
			name: "n".repeat(SAVED_NAME_MAX_CHARS),
			sql: "select 1",
			at: 1,
		});
		const overCap = store.save({
			id: "q-2",
			name: "n".repeat(SAVED_NAME_MAX_CHARS + 1),
			sql: "select 2",
			at: 2,
		});

		expect(atCap.refused).toBeNull();
		expect(overCap.refused).toBe("overlong");
		expect(overCap.saved).toBeNull();
		expect(store.list().map((row) => row.id)).toEqual(["q-1"]);
	});

	it("refuses a new name once the cap is reached, and keeps every saved query", () => {
		const full = Array.from({ length: SAVED_MAX_ENTRIES }, (_, index) =>
			saved({ id: `q-${index}`, name: `Query ${index}`, updatedAt: index }),
		);

		const result = upsertSaved(full, {
			id: "new",
			name: "One more",
			sql: "select 1",
			at: 9_999,
		});

		expect(result.refused).toBe("full");
		expect(result.saved).toBeNull();
		expect(result.list).toHaveLength(SAVED_MAX_ENTRIES);
		expect(result.list.some((row) => row.name === "One more")).toBe(false);
	});

	it("still updates an existing query when the store is full", () => {
		const full = Array.from({ length: SAVED_MAX_ENTRIES }, (_, index) =>
			saved({ id: `q-${index}`, name: `Query ${index}`, updatedAt: index }),
		);

		const result = upsertSaved(full, {
			id: "ignored",
			name: "Query 3",
			sql: "select 42",
			at: 9_999,
		});

		expect(result.refused).toBeNull();
		expect(result.list[0]).toMatchObject({ id: "q-3", sql: "select 42" });
	});

	it("reports an unwritable store instead of pretending it saved", () => {
		const storage = fakeStorage();
		storage.limit = 0;
		const store = createSavedStore({ storage, scope: SCOPE });

		const result = store.save({
			id: "q-1",
			name: "Totals",
			sql: "select 1",
			at: 1,
		});

		expect(result.refused).toBe("unwritable");
		expect(store.list()).toHaveLength(1);
		expect(storage.getItem(savedKey(SCOPE))).toBeNull();
	});

	it("drops only the entries a corrupt payload ruined", () => {
		const storage = fakeStorage();
		storage.setItem(
			savedKey(SCOPE),
			JSON.stringify([saved({ id: "good" }), { name: 12 }, null]),
		);

		expect(
			createSavedStore({ storage, scope: SCOPE })
				.list()
				.map((row) => row.id),
		).toEqual(["good"]);
	});

	it("keeps two connectors' saved queries apart", () => {
		const storage = fakeStorage();
		createSavedStore({ storage, scope: SCOPE }).save({
			id: "mine",
			name: "Mine",
			sql: "select 1",
			at: 1,
		});
		createSavedStore({ storage, scope: OTHER }).save({
			id: "theirs",
			name: "Theirs",
			sql: "select 2",
			at: 2,
		});

		expect(
			createSavedStore({ storage, scope: SCOPE })
				.list()
				.map((row) => row.id),
		).toEqual(["mine"]);
	});

	it("removes a saved query by id", () => {
		const storage = fakeStorage();
		const store = createSavedStore({ storage, scope: SCOPE });
		store.save({ id: "a", name: "A", sql: "select 1", at: 1 });
		store.save({ id: "b", name: "B", sql: "select 2", at: 2 });

		expect(store.remove("a").map((row) => row.id)).toEqual(["b"]);
		expect(createSavedStore({ storage, scope: SCOPE }).list()).toHaveLength(1);
	});

	it("restores a removed query in its place and after a reload", () => {
		const storage = fakeStorage();
		const store = createSavedStore({ storage, scope: SCOPE });
		store.save({ id: "a", name: "A", sql: "select 1", at: 1 });
		store.save({ id: "b", name: "B", sql: "select 2", at: 2 });
		const removed = store.list().find((row) => row.id === "a");
		if (removed === undefined) throw new Error("fixture missing");
		store.remove("a");

		expect(store.restore(removed).map((row) => row.id)).toEqual(["b", "a"]);
		expect(
			createSavedStore({ storage, scope: SCOPE })
				.list()
				.map((row) => row.id),
		).toEqual(["b", "a"]);
	});

	it("does not restore a query whose name was taken since", () => {
		const store = createSavedStore({ storage: fakeStorage(), scope: SCOPE });
		store.save({ id: "a", name: "A", sql: "select 1", at: 1 });
		const removed = store.list()[0];
		if (removed === undefined) throw new Error("fixture missing");
		store.remove("a");
		store.save({ id: "c", name: "a", sql: "select 3", at: 3 });

		expect(store.restore(removed).map((row) => row.id)).toEqual(["c"]);
	});

	it("orders the list by most recently updated", () => {
		const store = createSavedStore({ storage: fakeStorage(), scope: SCOPE });
		store.save({ id: "a", name: "A", sql: "select 1", at: 10 });
		store.save({ id: "b", name: "B", sql: "select 2", at: 20 });
		const result = store.save({ id: "c", name: "A", sql: "select 3", at: 30 });

		expect(result.list.map((row) => row.id)).toEqual(["a", "b"]);
	});
});
