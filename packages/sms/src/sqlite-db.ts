import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { setTimeout as pause } from "node:timers/promises";

import { z } from "zod";

import { storedSms, type SmsStorage, type StoredSms } from "./storage.js";

const payload = z.string();
const sqliteError = z.object({ errcode: z.int() });
const suppressionSetting = z.boolean();

function decode(
	row: Record<string, SQLOutputValue> | undefined,
): StoredSms | null {
	if (!row) return null;
	const raw = payload.safeParse(row.payload);
	if (!raw.success) throw new Error("Invalid stored SMS record.");
	return storedSms.parse(JSON.parse(raw.data));
}

const prunable = `json_extract(payload, '$.state.type') IN ('not_sent','rejected','accepted','delivery')`;
function prepare(db: DatabaseSync) {
	db.exec(`
  CREATE TABLE IF NOT EXISTS senly_sms_messages (
   namespace TEXT NOT NULL,
   payload TEXT NOT NULL CHECK(json_valid(payload)),
   id TEXT AS (json_extract(payload, '$.id')) NOT NULL,
   key_hash TEXT AS (json_extract(payload, '$.keyHash')) NOT NULL,
   fingerprint TEXT AS (json_extract(payload, '$.fingerprint')) NOT NULL,
   version INTEGER AS (json_extract(payload, '$.version')) NOT NULL CHECK(version >= 0),
   UNIQUE(namespace, id),
   UNIQUE(namespace, key_hash)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS senly_sms_retention
  ON senly_sms_messages(namespace, json_extract(payload, '$.updatedAt')) WHERE ${prunable};
  CREATE TABLE IF NOT EXISTS senly_sms_suppressions (
   namespace TEXT NOT NULL,
   recipient_hash TEXT NOT NULL,
   PRIMARY KEY(namespace,recipient_hash)
  ) STRICT;
 `);
	return {
		insert: db.prepare(`
    INSERT INTO senly_sms_messages(namespace,payload) VALUES (?,?)
    ON CONFLICT(namespace,key_hash) DO NOTHING
 `),
		byId: db.prepare(
			"SELECT payload FROM senly_sms_messages WHERE namespace = ? AND id = ?",
		),
		byKey: db.prepare(
			"SELECT payload FROM senly_sms_messages WHERE namespace = ? AND key_hash = ?",
		),
		dispatch: db.prepare(`
 UPDATE senly_sms_messages SET payload =
   CASE WHEN EXISTS (SELECT 1 FROM senly_sms_suppressions
      WHERE namespace = ? AND recipient_hash = json_extract(payload, '$.recipientHash'))
   THEN json_set(payload,'$.state',json('{"type":"rejected","reason":"opted_out"}'),'$.completedAt',?,'$.updatedAt',?,'$.version',version+1)
   ELSE json_set(payload,'$.state',json('{"type":"sending"}'),'$.deadlineAt',?,'$.updatedAt',?,'$.version',version+1)
   END
 WHERE namespace = ? AND id = ? AND version = ? AND json_extract(payload,'$.state.type') = 'claimed'
 AND json_extract(payload,'$.attemptId') = ? AND json_extract(payload,'$.recipientHash') IS NOT NULL
 RETURNING payload
 `),
		update: db.prepare(`
    UPDATE senly_sms_messages SET payload = ?
    WHERE namespace = ? AND id = ? AND key_hash = ? AND fingerprint = ? AND version = ?
 `),
		suppressed: db.prepare(
			"SELECT 1 FROM senly_sms_suppressions WHERE namespace = ? AND recipient_hash = ?",
		),
		suppress: db.prepare(
			"INSERT INTO senly_sms_suppressions(namespace, recipient_hash) VALUES (?,?) ON CONFLICT DO NOTHING",
		),
		unsuppress: db.prepare(
			"DELETE FROM senly_sms_suppressions WHERE namespace = ? AND recipient_hash = ?",
		),
		prune: db.prepare(`
    DELETE FROM senly_sms_messages WHERE rowid IN (
     SELECT rowid FROM senly_sms_messages
     WHERE namespace = ? AND ${prunable}
     AND json_extract(payload, '$.updatedAt') < ?
     AND COALESCE(json_extract(payload,'$.retryAt'),0) <= ?
     AND NOT EXISTS (
       SELECT 1 FROM json_each(senly_sms_messages.payload,'$.history') AS attempt
       WHERE json_extract(attempt.value,'$.retryAt') > ?
     )
     ORDER BY json_extract(payload, '$.updatedAt'), rowid
     LIMIT ?
    )
 `),
	};
}

function requireAutocommit(db: DatabaseSync) {
	if (db.isTransaction !== false)
		throw new Error(
			"SMS storage requires a SQLite connection outside a transaction.",
		);
}

function busy(error: unknown) {
	if (!(error instanceof Error)) return false;
	const parsed = sqliteError.safeParse(error);
	if (!parsed.success) return false;
	const primary = parsed.data.errcode & 255;
	return primary === 5 || primary === 6;
}

export function sqliteDatabase(db: DatabaseSync, namespace: string) {
	requireAutocommit(db);
	let closed = false;
	let statements: ReturnType<typeof prepare> | undefined;
	const timeout = db.prepare("PRAGMA busy_timeout");

	async function run<T>(
		execute: (sql: ReturnType<typeof prepare>) => T,
	): Promise<T> {
		for (let delay = 10; ; delay *= 2) {
			if (closed) throw new Error("SMS storage is closed.");
			requireAutocommit(db);
			const previous = Number(timeout.get()?.timeout ?? 0);
			if (previous) db.exec("PRAGMA busy_timeout = 0");
			try {
				return execute((statements ??= prepare(db)));
			} catch (error) {
				if (delay > 1280 || !busy(error)) throw error;
			} finally {
				if (previous) db.exec(`PRAGMA busy_timeout = ${previous}`);
			}
			await pause(delay);
		}
	}

	return {
		async insert(record) {
			const next = storedSms.parse(record);
			if (next.version !== 0)
				throw new RangeError("An SMS record must start at version zero.");
			return run(
				(sql) =>
					Number(sql.insert.run(namespace, JSON.stringify(next)).changes) === 1,
			);
		},
		async read(id) {
			return run((sql) => decode(sql.byId.get(namespace, id)));
		},
		async findByKey(keyHash) {
			return run((sql) => decode(sql.byKey.get(namespace, keyHash)));
		},
		async startDispatch(claim, deadlineAt) {
			return run((sql) => {
				const now = Date.now();
				return decode(
					sql.dispatch.get(
						namespace,
						now,
						now,
						deadlineAt,
						now,
						namespace,
						claim.id,
						claim.version,
						claim.attemptId,
					),
				);
			});
		},
		async compareAndSet(expectedVersion, record) {
			const next = storedSms.parse(record);
			if (next.version !== expectedVersion + 1) return false;
			return run(
				(sql) =>
					Number(
						sql.update.run(
							JSON.stringify(next),
							namespace,
							next.id,
							next.keyHash,
							next.fingerprint,
							expectedVersion,
						).changes,
					) === 1,
			);
		},
		async isSuppressed(recipientHash) {
			return run((sql) => !!sql.suppressed.get(namespace, recipientHash));
		},
		async setSuppressed(recipientHash, suppressed) {
			if (!suppressionSetting.safeParse(suppressed).success)
				throw new TypeError("Expected a boolean suppression setting.");
			return run((sql) => {
				(suppressed ? sql.suppress : sql.unsuppress).run(
					namespace,
					recipientHash,
				);
			});
		},
		async prune(before, limit) {
			if (
				!Number.isSafeInteger(before) ||
				!Number.isSafeInteger(limit) ||
				limit < 1
			)
				throw new RangeError(
					"Use a timestamp in milliseconds and a positive pruning limit.",
				);
			return run((sql) =>
				Number(
					sql.prune.run(namespace, before, Date.now(), Date.now(), limit)
						.changes,
				),
			);
		},
		async close() {
			closed = true;
		},
	} satisfies SmsStorage & { close(): Promise<void> };
}
