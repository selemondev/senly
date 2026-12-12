import { describe, expect, it } from "vitest";

import {
	processWebhookOnce,
	type VerifiedWebhook,
	type WebhookReceiptStore,
} from "../src/index.js";

function delivery(id = "whd_1"): VerifiedWebhook<{ id: string }> {
	const event = { id: "evt_1" };
	return {
		ok: true,
		event,
		body: JSON.stringify(event),
		id,
		timestamp: 1,
		signature: "verified",
		headers: {
			"webhook-id": id,
			"webhook-timestamp": "1",
			"webhook-signature": "verified",
		},
	};
}

function receiver() {
	let now = 0;
	const entries = new Map<string, { value: unknown; expires: number }>();
	function read(key: string) {
		const entry = entries.get(key);
		return entry && entry.expires > now ? entry.value : null;
	}
	const store: WebhookReceiptStore = {
		async get<T>(key: string) {
			// SAFETY: Each key is read with the same type written by processWebhookOnce.
			return read(key) as T | null;
		},
		async setIfAbsent(key, value, ttl) {
			if (read(key) !== null) return false;
			entries.set(key, { value, expires: now + ttl });
			return true;
		},
		async delIfValue(key, value) {
			return read(key) === value && entries.delete(key);
		},
	};
	return {
		options: { store, scope: "orders", leaseMs: 10, retentionMs: 100 },
		advance(ms: number) {
			now += ms;
		},
	};
}

describe("processWebhookOnce recovery", () => {
	it("suppresses lost acknowledgements only for the same delivery during retention", async () => {
		const { options, advance } = receiver();
		const calls: string[] = [];
		const handle = async (event: { id: string }) => {
			calls.push(event.id);
		};
		const send = (id?: string) =>
			processWebhookOnce(delivery(id), options, handle);
		expect(await send()).toBe("processed");
		expect(await send()).toBe("duplicate");
		expect(await send("whd_2")).toBe("processed");
		advance(100);
		expect(await send()).toBe("processed");
		expect(calls).toEqual(["evt_1", "evt_1", "evt_1"]);
	});

	it("repeats a handler after a crash but an event-keyed effect survives once", async () => {
		const { options, advance } = receiver();
		const applied = new Set<string>();
		const committed = Promise.withResolvers<void>();
		let attempts = 0;
		const handle = async (event: { id: string }) => {
			attempts++;
			applied.add(event.id);
			if (attempts === 1) {
				committed.resolve();
				// Simulate process loss without a receipt or finally cleanup.
				await new Promise<void>(() => {});
			}
		};
		const send = () => processWebhookOnce(delivery(), options, handle);
		void send();
		await committed.promise;
		expect(await send()).toBe("busy");
		advance(10);
		expect(await send()).toBe("processed");
		expect(await send()).toBe("duplicate");
		expect(attempts).toBe(2);
		expect([...applied]).toEqual(["evt_1"]);
	});

	it("prevents a failing stale worker from releasing its successor's lease", async () => {
		const { options, advance } = receiver();
		function start() {
			const entered = Promise.withResolvers<void>();
			const finish = Promise.withResolvers<void>();
			const result = processWebhookOnce(delivery(), options, async () => {
				entered.resolve();
				await finish.promise;
			});
			return { entered: entered.promise, finish, result };
		}
		const first = start();
		await first.entered;
		advance(10);
		const second = start();
		await second.entered;
		first.finish.reject(new Error("late failure"));
		await expect(first.result).rejects.toThrow("late failure");
		const retry = () =>
			processWebhookOnce(delivery(), options, async () => {
				throw new Error("unexpected third handler");
			});
		expect(await retry()).toBe("busy");
		second.finish.resolve();
		expect(await second.result).toBe("processed");
		expect(await retry()).toBe("duplicate");
	});
});
