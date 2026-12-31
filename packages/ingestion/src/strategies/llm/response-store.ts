import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import { decodePayload, encodeCheckpoint } from "../../checkpoint";
import { InvalidCheckpointError } from "../../errors";
import type {
	IngestionRuntime,
	IngestionStore,
	JsonValue,
	SeriesLease,
	StoredCheckpoint,
} from "../../types";

async function readCheckpoint(store: IngestionStore, key: string) {
	const entry = await store.get(key);
	if (entry !== null || (!store.durable && !store.confirmNew)) return entry;
	if ((await store.confirmNew?.(key)) === true) return null;
	const concurrent = await store.get(key);
	if (concurrent === null)
		throw new InvalidCheckpointError("Missing background response checkpoint");
	return concurrent;
}

export async function updateResponse<T>(
	store: IngestionRuntime["store"],
	key: string,
	decide: (current: JsonValue | undefined) => { value?: string; result: T },
): Promise<T> {
	for (let attempt = 0; attempt < 12; attempt++) {
		if (attempt)
			await delay(1 + Math.floor(Math.random() * Math.min(64, 2 ** attempt)));
		let lease: SeriesLease | undefined;
		try {
			let scope = key;
			let entry: StoredCheckpoint | null;
			let swap: SeriesLease["compareAndSwap"];
			if ("acquire" in store) {
				const acquired = await store.acquire(key);
				if (!acquired) continue;
				lease = acquired;
				scope = JSON.stringify([store.storeId, key]);
				entry = acquired.checkpoint;
				swap = (expected, next) => acquired.compareAndSwap(expected, next);
			} else {
				entry = await readCheckpoint(store, key);
				swap = (expected, next) =>
					store.compareAndSwap(
						key,
						expected?.revision ?? null,
						next,
						expected?.value,
					);
			}
			const current = entry ? decodePayload(scope, entry) : undefined;
			if (entry !== null && current === undefined)
				throw new InvalidCheckpointError(
					"Invalid background response checkpoint",
				);
			const { value, result } = decide(current);
			if (value === undefined) return result;
			const saved = await swap(
				entry,
				encodeCheckpoint(scope, randomUUID(), value),
			);
			if (saved === true) return result;
			if (saved !== false)
				throw new TypeError("compareAndSwap must return a boolean");
		} catch (cause) {
			if (
				attempt >= 2 ||
				cause instanceof InvalidCheckpointError ||
				cause instanceof TypeError
			)
				throw cause;
		} finally {
			if (lease) await lease.release();
		}
	}
	throw new Error("Another writer is updating this background response");
}
