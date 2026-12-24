import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import type { IngestionStore } from "../../src/index";

export async function checkStore(store: IngestionStore) {
	const key = randomUUID();
	const initial = { revision: randomUUID(), value: "first" };
	const contenders = Array.from({ length: 16 }, () => ({
		revision: randomUUID(),
		value: "next",
	}));
	assert.equal(await store.get(key), null);
	assert.ok(await store.compareAndSwap(key, null, initial, undefined));
	assert.ok(await store.compareAndSwap(key, null, initial, undefined));
	assert.equal(
		await store.compareAndSwap(
			key,
			null,
			{ ...initial, value: "different" },
			undefined,
		),
		false,
	);
	assert.equal(
		await store.compareAndSwap(
			key,
			initial.revision,
			{ revision: randomUUID(), value: "stale" },
			"wrong",
		),
		false,
	);
	assert.deepEqual(await store.get(key), initial);
	const results = await Promise.all(
		contenders.map((next) =>
			store.compareAndSwap(key, initial.revision, next, initial.value),
		),
	);
	assert.equal(results.filter(Boolean).length, 1);
	const winner = contenders[results.indexOf(true)];
	assert.ok(winner);
	assert.ok(
		await store.compareAndSwap(key, initial.revision, winner, initial.value),
	);
	assert.equal(
		await store.compareAndSwap(key, null, initial, undefined),
		false,
	);
	assert.equal(
		await store.compareAndSwap(
			key,
			initial.revision,
			{
				revision: randomUUID(),
				value: "late",
			},
			initial.value,
		),
		false,
	);
	assert.deepEqual(await store.get(key), winner);
}
