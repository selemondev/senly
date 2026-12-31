import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";

import { sqliteDatabase } from "./sqlite-db.js";
import type { SmsStorage } from "./storage.js";

if (!parentPort)
	throw new Error("The SMS SQLite worker requires a parent port.");
const port = parentPort;
const db = new DatabaseSync(workerData.path);
type Operations = {
	[K in keyof SmsStorage]: (
		...args: Parameters<SmsStorage[K]>
	) => ReturnType<SmsStorage[K]>;
};
const storage: Operations = sqliteDatabase(db, workerData.namespace);

port.on(
	"message",
	async <K extends keyof SmsStorage>(
		request: { id: number; method: K; args: Parameters<SmsStorage[K]> } | null,
	) => {
		if (!request) {
			db.close();
			port.close();
			return;
		}
		const { id, method, args } = request;
		try {
			const value = await storage[method](...args);
			port.postMessage({ id, value });
		} catch (error) {
			port.postMessage({ id, error });
		}
	},
);
