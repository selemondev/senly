import type { DatabaseSync } from "node:sqlite";

import type { IngestionStore } from "../../src/index";

export const checkpointStore = (db: DatabaseSync): IngestionStore => {
	db.exec(
		"CREATE TABLE IF NOT EXISTS checkpoints (key TEXT PRIMARY KEY, revision TEXT NOT NULL, value TEXT NOT NULL)",
	);
	db.exec("CREATE TABLE IF NOT EXISTS known_series (key TEXT PRIMARY KEY)");
	db.exec(
		"CREATE TRIGGER IF NOT EXISTS register_series AFTER INSERT ON checkpoints BEGIN INSERT INTO known_series(key) VALUES(new.key); END",
	);
	const known = db.prepare("SELECT key FROM known_series WHERE key = ?");
	const read = db.prepare(
		"SELECT revision, value FROM checkpoints WHERE key = ?",
	);
	const create = db.prepare(
		`INSERT INTO checkpoints (key, revision, value) VALUES (?, ?, ?)
		ON CONFLICT(key) DO UPDATE SET revision = excluded.revision
		WHERE revision = excluded.revision AND value = excluded.value`,
	);
	const update = db.prepare(
		`UPDATE checkpoints SET revision = ?, value = ? WHERE key = ? AND
		((revision = ? AND value = ? AND revision <> ?) OR (revision = ? AND value = ?))`,
	);
	return {
		durable: true,
		confirmNew: async (key) => !known.get(key),
		async get(key) {
			const row = read.get(key);
			return row
				? { revision: String(row.revision), value: String(row.value) }
				: null;
		},
		async compareAndSwap(key, expected, { revision, value }, expectedValue) {
			if (expected === null && expectedValue !== undefined) return false;
			const result =
				expected === null
					? create.run(key, revision, value)
					: update.run(
							revision,
							value,
							key,
							expected,
							expectedValue ?? null,
							revision,
							revision,
							value,
						);
			return result.changes === 1;
		},
	};
};
