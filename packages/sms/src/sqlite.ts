import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";

import { z } from "zod";

import { sqliteDatabase } from "./sqlite-db.js";
import type { SmsStorage } from "./storage.js";

type Results = { [K in keyof SmsStorage]: Awaited<ReturnType<SmsStorage[K]>> };
type Result = Results[keyof SmsStorage];
const namespaceSchema = z
	.string()
	.refine((name) => name.trim().length > 0 && !/[\0\uD800-\uDFFF]/u.test(name));

export interface SqliteStorage extends SmsStorage {
	close(): Promise<void>;
}

export function sqliteStorage(
	database: DatabaseSync | string,
	namespace: string,
): SqliteStorage {
	if (!namespaceSchema.safeParse(namespace).success)
		throw new TypeError("Use a nonempty SMS storage namespace.");
	if (database instanceof DatabaseSync)
		return sqliteDatabase(database, namespace);
	if (!database.trim() || database.includes("\0"))
		throw new TypeError("Use a nonempty SQLite path.");
	const source = import.meta.url.endsWith(".ts");
	const worker = new Worker(
		new URL(
			source ? "./sqlite-worker.ts" : "./sqlite-worker.js",
			import.meta.url,
		),
		{
			workerData: { path: database, namespace },
			execArgv: source ? ["--import", import.meta.resolve("tsx/esm")] : [],
		},
	);
	const pending = new Map<
		number,
		{ resolve(result: Result): void; reject(error: Error): void }
	>();
	let sequence = 0;
	let closed = false;
	let failure: Error | undefined;
	function fail(error: Error) {
		failure ??= error;
		for (const call of pending.values()) call.reject(error);
		pending.clear();
	}
	const exit = new Promise<void>((resolve) => {
		worker.once("exit", (code) => {
			if (!closed || pending.size)
				fail(new Error("SMS storage worker exited with code " + code + "."));
			resolve();
		});
	});
	function idle() {
		if (pending.size) return;
		if (closed) worker.postMessage(null);
		else worker.unref();
	}
	worker.on("error", fail);
	worker.on("messageerror", (error: Error) => {
		fail(error);
		void worker.terminate();
	});
	worker.on("message", ({ id, value, error }) => {
		const call = pending.get(id);
		if (!call) return;
		pending.delete(id);
		if (error) call.reject(error);
		else call.resolve(value);
		idle();
	});
	worker.unref();

	function request<K extends keyof SmsStorage>(
		method: K,
		...args: Parameters<SmsStorage[K]>
	) {
		type Output = Results[K];
		return new Promise<Output>((resolve, reject) => {
			if (closed) return reject(new Error("SMS storage is closed."));
			if (failure) return reject(failure);
			const id = ++sequence;
			worker.postMessage({ id, method, args });
			worker.ref();
			pending.set(id, { resolve: (value: Output) => resolve(value), reject });
		});
	}

	return {
		insert: (row) => request("insert", row),
		read: (id) => request("read", id),
		findByKey: (key) => request("findByKey", key),
		startDispatch: (claim, deadlineAt) =>
			request("startDispatch", claim, deadlineAt),
		compareAndSet: (version, next) => request("compareAndSet", version, next),
		isSuppressed: (hash) => request("isSuppressed", hash),
		setSuppressed: (hash, suppressed) =>
			request("setSuppressed", hash, suppressed),
		prune: (before, limit) => request("prune", before, limit),
		close() {
			if (!closed && !failure) {
				closed = true;
				worker.ref();
				idle();
			}
			return exit;
		},
	};
}
