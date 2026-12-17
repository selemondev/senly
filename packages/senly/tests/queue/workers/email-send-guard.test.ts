import { describe, expect, it } from "vitest";

import {
	sendEmailOnce,
	UnconfirmedEmailDelivery,
} from "@/core/queue/workers/email-send-guard";
import type { RedisClient } from "@/core/types/redis";

class FakeRedis implements RedisClient {
	values = new Map<string, unknown>();
	ttls = new Map<string, number>();

	prefixKey(key: string) {
		return `test:${key}`;
	}

	async get<T>(key: string): Promise<T | null> {
		// SAFETY: tests store and read back the same value type under each key.
		return (this.values.get(key) as T | undefined) ?? null;
	}

	async set<T>(key: string, value: T, ttlMs?: number): Promise<void> {
		this.values.set(key, value);
		if (ttlMs !== undefined) this.ttls.set(key, ttlMs);
	}

	async setIfAbsent<T>(
		key: string,
		value: T,
		ttlMs?: number,
	): Promise<boolean> {
		if (this.values.has(key)) return false;
		this.values.set(key, value);
		if (ttlMs !== undefined) this.ttls.set(key, ttlMs);
		return true;
	}

	async del(key: string): Promise<void> {
		this.values.delete(key);
	}

	async delIfValue<T>(key: string, value: T): Promise<boolean> {
		if (this.values.get(key) !== value) return false;
		this.values.delete(key);
		return true;
	}

	async consume(_key: string, _maxRequests: number, _windowSeconds: number) {
		return { admitted: true, count: 1, remaining: 0, reset: 1 };
	}

	async consumeAll(buckets: readonly unknown[]) {
		return buckets.map(() => ({
			admitted: true,
			count: 1,
			remaining: 0,
			reset: 1,
		}));
	}

	getRawClient() {
		return this;
	}
}

const logger = {
	set() {},
	flush: async () => {},
	logWarning() {},
	info() {},
	warn() {},
	error() {},
};

const outbox = () => {
	const sent: string[] = [];
	return {
		sent,
		send: async (id: string) => {
			sent.push(id);
			return id;
		},
	};
};

const claimKey = (jobId: string) => `coord:email:send:${jobId}`;

describe("email job claim", () => {
	it("sends nothing when the same job runs again after a finished send", async () => {
		const redis = new FakeRedis();
		const mail = outbox();
		const options = { redis, logger, jobId: "job-1" };

		const first = await sendEmailOnce(options, () => mail.send("invoice"));
		const second = await sendEmailOnce(options, () => mail.send("invoice"));

		expect(first).toBe("invoice");
		expect(second).toBeUndefined();
		expect(mail.sent).toEqual(["invoice"]);
		expect(redis.values.get(claimKey("job-1"))).toBe("sent");
		expect(redis.ttls.get(claimKey("job-1"))).toBe(24 * 60 * 60_000);
	});

	it("does not repeat a send when the provider acknowledgement is lost", async () => {
		const options = { redis: new FakeRedis(), logger, jobId: "lost-ack" };
		const mail = outbox();
		await expect(
			sendEmailOnce(options, async () => {
				await mail.send("renewal");
				throw new UnconfirmedEmailDelivery("unknown");
			}),
		).rejects.toThrow("unknown");
		await expect(
			sendEmailOnce(options, () => mail.send("renewal")),
		).rejects.toThrow();
		expect(mail.sent).toEqual(["renewal"]);
	});
	it("fails and sends nothing when another worker holds an unfinished claim", async () => {
		const redis = new FakeRedis();
		const mail = outbox();
		await redis.setIfAbsent(claimKey("job-2"), "worker-token");

		await expect(
			sendEmailOnce({ redis, logger, jobId: "job-2" }, () =>
				mail.send("invoice"),
			),
		).rejects.toThrow(
			"Email job job-2 is already being sent by another worker",
		);

		expect(mail.sent).toEqual([]);
		expect(redis.values.get(claimKey("job-2"))).toBe("worker-token");
	});

	it("frees the claim after a failed send so the retry sends exactly one email", async () => {
		const redis = new FakeRedis();
		const mail = outbox();
		const options = { redis, logger, jobId: "job-3" };

		await expect(
			sendEmailOnce(options, async () => {
				throw new Error("provider timeout");
			}),
		).rejects.toThrow("provider timeout");
		expect(redis.values.has(claimKey("job-3"))).toBe(false);

		const retry = await sendEmailOnce(options, () => mail.send("invoice"));
		const again = await sendEmailOnce(options, () => mail.send("invoice"));

		expect(retry).toBe("invoice");
		expect(again).toBeUndefined();
		expect(mail.sent).toEqual(["invoice"]);
	});

	it("does not free a claim another worker took over before the failure", async () => {
		const redis = new FakeRedis();
		const options = { redis, logger, jobId: "job-4" };

		await expect(
			sendEmailOnce(options, async () => {
				redis.values.set(claimKey("job-4"), "other-worker-token");
				throw new Error("provider timeout");
			}),
		).rejects.toThrow("provider timeout");

		expect(redis.values.get(claimKey("job-4"))).toBe("other-worker-token");
	});

	it("sends every time when the job has no id to claim", async () => {
		const redis = new FakeRedis();
		const mail = outbox();

		await sendEmailOnce({ redis, logger }, () => mail.send("a"));
		await sendEmailOnce({ redis, logger }, () => mail.send("b"));

		expect(mail.sent).toEqual(["a", "b"]);
		expect(redis.values.size).toBe(0);
	});
});
