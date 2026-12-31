import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { uuidv7 } from "uuidv7";
import { test, type TestContext } from "vitest";

import { sqliteStorage } from "../src/sqlite.js";
import { storedSms, type StoredSms } from "../src/storage.js";

const digest = "a".repeat(64);
function row(state: StoredSms["state"], updatedAt = 1) {
	return storedSms.parse({
		id: "sms_" + uuidv7(),
		keyHash: randomUUID().replaceAll("-", "").repeat(2),
		fingerprint: digest,
		recipientHash: digest,
		provider: "test",
		accountScope: digest,
		attemptId: randomUUID(),
		version: 0,
		updatedAt,
		state,
	});
}
function temporaryPath(t: TestContext) {
	const folder = mkdtempSync(join(tmpdir(), "senly-sqlite-"));
	t.onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
	return join(folder, "messages.sqlite");
}

test("SQLite waits outside the event loop and drains pending writes before closing", async (t) => {
	const path = temporaryPath(t);
	const db = new DatabaseSync(path);
	const store = sqliteStorage(path, "tenant");
	const first = row({ type: "sending" });
	await store.insert(first);
	db.exec("BEGIN IMMEDIATE");
	try {
		const release = setTimeout(() => db.exec("COMMIT"), 50);
		try {
			const fresh = { ...first, version: 1 };
			const change = store.compareAndSet(0, fresh);
			const close = store.close();
			await assert.rejects(store.read(first.id), /closed/);
			assert.equal(await change, true);
			await close;
			await store.close();
		} finally {
			clearTimeout(release);
		}
	} finally {
		await store.close();
		db.close();
	}
	const reopened = sqliteStorage(path, "tenant");
	try {
		assert.equal((await reopened.read(first.id))?.version, 1);
	} finally {
		await reopened.close();
	}
});

test("a borrowed connection retains its configured timeout, transaction boundaries and ownership", async (t) => {
	const path = temporaryPath(t);
	const owner = new DatabaseSync(path);
	const borrowed = new DatabaseSync(path, { timeout: 5000 });
	const store = sqliteStorage(borrowed, "tenant");
	try {
		await store.isSuppressed(digest);
		owner.exec("BEGIN IMMEDIATE");
		const start = performance.now();
		const release = setTimeout(() => owner.exec("COMMIT"), 30);
		try {
			const pending = store.setSuppressed(digest, true);
			assert.ok(performance.now() - start < 1500);
			assert.equal(
				borrowed.prepare("PRAGMA busy_timeout").get()?.timeout,
				5000,
			);
			await pending;
		} finally {
			clearTimeout(release);
		}
		borrowed.exec("BEGIN");
		await assert.rejects(
			store.setSuppressed(digest, false),
			/outside a transaction/,
		);
		borrowed.exec("ROLLBACK");
		assert.equal(await store.isSuppressed(digest), true);
		await store.close();
		assert.equal(borrowed.isOpen, true);
	} finally {
		owner.close();
		borrowed.close();
	}
});

test("pruning is bounded and keeps uncertain submissions, pending retries and independent tenant opt-outs", async (t) => {
	const path = temporaryPath(t);
	const a = sqliteStorage(path, "a");
	const b = sqliteStorage(path, "b");
	try {
		const rejected = row({ type: "rejected", reason: "opted_out" });
		const accepted = row({ type: "accepted", providerMessageId: "id" }, 2);
		const keep = [
			row({ type: "unknown" }),
			row({ type: "claimed" }),
			row({ type: "sending" }),
			{
				...row({ type: "not_sent", reason: "rate_limited" }),
				retryAt: Date.now() + 60000,
			},
			row({ type: "rejected", reason: "invalid_message" }, 10),
		];
		await Promise.all([a.insert(rejected), b.insert(rejected)]);
		await a.setSuppressed(digest, true);
		for (const entry of [accepted, ...keep]) await a.insert(entry);
		await assert.rejects(a.prune(10, -1));
		assert.equal(await a.prune(10, 1), 1);
		assert.equal(await a.findByKey(rejected.keyHash), null);
		assert.deepEqual(await b.read(rejected.id), rejected);
		assert.deepEqual(await a.read(accepted.id), accepted);
		assert.equal(await a.prune(10, 20), 1);
		for (const entry of keep) assert.deepEqual(await a.read(entry.id), entry);
		assert.equal(await a.isSuppressed(digest), true);
		assert.equal(await b.isSuppressed(digest), false);
		await a.setSuppressed(digest, false);
		assert.equal(await a.isSuppressed(digest), false);
	} finally {
		await Promise.all([a.close(), b.close()]);
	}
});

test("worker setup failure rejects all callers and lets the store close", async (t) => {
	const path = temporaryPath(t);
	const store = sqliteStorage(join(path, "missing.sqlite"), "a");
	await Promise.all([
		assert.rejects(store.read("one")),
		assert.rejects(store.read("two")),
	]);
	await assert.rejects(store.read("three"));
	await store.close();
});

test("an idle worker permits process exit after an awaited write", async (t) => {
	const path = temporaryPath(t);
	execFileSync(
		process.execPath,
		[
			"--conditions=dev-source",
			"--import",
			"tsx",
			"--input-type=module",
			"-e",
			`
  import {sqliteStorage} from "./src/sqlite.ts"
  await sqliteStorage(process.argv[1],"idle").setSuppressed("${digest}",true)
 `,
			path,
		],
		{ timeout: 10000 },
	);
	const db = new DatabaseSync(path);
	try {
		assert.equal(await sqliteStorage(db, "idle").isSuppressed(digest), true);
	} finally {
		db.close();
	}
});
