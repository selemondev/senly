import { createHash, randomUUID } from "node:crypto";

import { storedSms, type StoredSms } from "@senly/sms";
import { Queue } from "bullmq";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { realClock } from "@/core/context/clock";
import { redisSmsStorage } from "@/core/sms/redis-storage";
import {
	createTestRedis,
	redisUnavailableReason,
	type TestRedis,
} from "@/test-support/redis-harness";

const hash = () => createHash("sha256").update(randomUUID()).digest("hex");

function claim() {
	return storedSms.parse({
		id: "sms_018f38a7-a2d9-7fcc-aaf8-" + randomUUID().slice(-12),
		attemptId: randomUUID(),
		keyHash: hash(),
		fingerprint: hash(),
		recipientHash: hash(),
		provider: "local",
		accountScope: hash(),
		version: 0,
		state: { type: "claimed" },
	});
}

describe.skipIf(redisUnavailableReason() !== null)("Redis SMS storage", () => {
	let redis: TestRedis;
	let queue: Queue;

	beforeAll(async () => {
		redis = await createTestRedis();
		queue = new Queue("sms-store-test", { connection: redis.connection });
		const client = await queue.getBackend().client;
		client.defineCommand("smsTestTtl", {
			numberOfKeys: 1,
			lua: "return redis.call('PTTL', KEYS[1])",
		});
	}, 60_000);

	afterAll(async () => {
		await queue?.close();
		await redis?.teardown();
	});

	async function keys(namespace: string) {
		const client = await queue.getBackend().client;
		const found = new Set<string>();
		let cursor = "0";
		do {
			const [next, page] = await client.scan(cursor, {
				MATCH: namespace + ":*",
			});
			for (const key of page) found.add(key);
			cursor = next;
		} while (cursor !== "0");
		return [...found];
	}

	async function lifetimes(namespace: string) {
		const client = await queue.getBackend().client;
		return Promise.all(
			(await keys(namespace)).map((key) =>
				client.runCommand("smsTestTtl", [key]),
			),
		);
	}

	it("allows one claim, one dispatch and one result per revision across competing workers", async () => {
		const stores = Array.from({ length: 32 }, () =>
			redisSmsStorage(queue, "race"),
		);
		const storage = redisSmsStorage(queue, "race");
		const first = claim();
		const claimed = await Promise.all(
			stores.map(async (store) => {
				const candidate = { ...claim(), keyHash: first.keyHash };
				return (await store.insert(candidate)) ? candidate : null;
			}),
		);
		expect(claimed.filter(Boolean)).toHaveLength(1);
		const winner = claimed.find((row) => row !== null);
		if (!winner) throw new Error("Missing claim.");
		expect(await storage.insert({ ...claim(), id: winner.id })).toBe(false);
		expect(await storage.read(winner.id)).toEqual(winner);
		expect(await lifetimes("race")).toEqual([-1, -1]);

		const attempts = await Promise.all(
			stores.map((store) => store.startDispatch(winner, 1000)),
		);
		expect(attempts.filter(Boolean)).toHaveLength(1);
		const sending = attempts.find((row) => row !== null);
		if (!sending) throw new Error("Missing dispatch.");
		expect(sending.state.type).toBe("sending");
		expect(await storage.read(winner.id)).toEqual(sending);
		expect(await lifetimes("race")).toEqual([-1, -1]);

		const accepted: StoredSms = {
			...sending,
			version: sending.version + 1,
			state: { type: "accepted", providerMessageId: "local-message" },
		};
		expect(
			await storage.compareAndSet(sending.version, {
				...accepted,
				fingerprint: hash(),
			}),
		).toBe(false);
		const results = await Promise.all(
			stores.map((store) => store.compareAndSet(sending.version, accepted)),
		);
		expect(results.filter(Boolean)).toHaveLength(1);
		expect(await storage.findByKey(winner.keyHash)).toEqual(accepted);
		expect(await storage.read(winner.id)).toEqual(accepted);
		const ttl = await lifetimes("race");
		expect(ttl).toHaveLength(2);
		for (const value of ttl) {
			expect(value).toBeGreaterThan(29 * 86_400_000);
			expect(value).toBeLessThanOrEqual(30 * 86_400_000);
		}
	});

	it("enforces opt-outs at dispatch even when another tenant sends the same claim", async () => {
		const a = redisSmsStorage(queue, "tenant-a");
		const b = redisSmsStorage(queue, "tenant-b");
		const recipientHash = hash();
		const row = { ...claim(), recipientHash };
		await a.insert(row);
		expect(await b.findByKey(row.keyHash)).toBeNull();
		await b.insert(row);
		await a.setSuppressed(recipientHash, true);
		expect(
			await a.startDispatch({ ...row, recipientHash: hash() }, 1000),
		).toBeNull();
		expect(
			await a.startDispatch({ ...row, attemptId: randomUUID() }, 1000),
		).toBeNull();
		expect((await a.startDispatch(row, 1000))?.state).toEqual({
			type: "rejected",
			reason: "opted_out",
		});
		expect((await b.startDispatch(row, 1000))?.state.type).toBe("sending");
		expect(await b.isSuppressed(recipientHash)).toBe(false);
		const restored = redisSmsStorage(queue, "tenant-a");
		expect(await restored.isSuppressed(recipientHash)).toBe(true);
		expect(
			(await lifetimes("tenant-a")).filter((ttl) => ttl === -1),
		).toHaveLength(1);
		await restored.setSuppressed(recipientHash, false);
		expect(await a.isSuppressed(recipientHash)).toBe(false);
	});

	it("retains unresolved messages indefinitely and respects retry deadlines from large histories", async () => {
		const storage = redisSmsStorage(queue, "retention");
		const row = claim();
		row.history = Array.from({ length: 256 }, () => ({
			provider: row.provider,
			accountScope: row.accountScope,
			attemptId: randomUUID(),
			startedAt: 0,
			state: {
				type: "not_sent",
				reason: "rate_limited",
				retryAfterMs: Number.MAX_SAFE_INTEGER,
			},
			retryAt: realClock.now().getTime() + 45 * 86_400_000,
		}));
		await storage.insert(row);
		const sending = await storage.startDispatch(row, 1000);
		if (!sending) throw new Error("Missing dispatch.");
		const unknown: StoredSms = {
			...sending,
			version: sending.version + 1,
			state: { type: "unknown" },
		};
		expect(await storage.compareAndSet(sending.version, unknown)).toBe(true);
		expect(await lifetimes("retention")).toEqual([-1, -1]);
		expect(await storage.read(row.id)).toEqual(unknown);
		expect(
			await storage.compareAndSet(unknown.version, {
				...unknown,
				version: unknown.version + 1,
				state: { type: "not_sent", reason: "unavailable" },
			}),
		).toBe(true);
		const ttl = await lifetimes("retention");
		expect(ttl).toHaveLength(2);
		for (const value of ttl) expect(value).toBeGreaterThan(44 * 86_400_000);
	});

	it("refuses to dispatch or return a corrupted message", async () => {
		const storage = redisSmsStorage(queue, "invalid");
		const row = claim();
		await storage.insert(row);
		const client = await queue.getBackend().client;
		const primary = (await keys("invalid")).find((key) =>
			key.endsWith(row.keyHash),
		);
		if (!primary) throw new Error("Missing message.");
		await client.set(
			primary,
			JSON.stringify({ ...row, state: { type: "broken" } }),
		);
		await expect(storage.read(row.id)).rejects.toThrow();
		await expect(storage.findByKey(row.keyHash)).rejects.toThrow();
		expect(await storage.startDispatch(row, 1000)).toBeNull();
	});
});
