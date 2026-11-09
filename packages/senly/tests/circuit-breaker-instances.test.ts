import { afterEach, expect, test, vi } from "vitest";

import { createProviderCircuitBreakers } from "@/core/circuit-breaker";
import {
	createWebhookCircuitBreakers,
	WEBHOOK_BREAKER_IDLE_MS,
} from "@/core/circuit-breaker/webhook-circuit-breaker";

afterEach(() => {
	vi.useRealTimers();
});

test("shutting down one instance's webhook breakers leaves another instance's breakers working", async () => {
	const replaced = createProviderCircuitBreakers();
	const current = createProviderCircuitBreakers();
	const currentBreaker = current.webhook.get("we_shared");
	replaced.webhook.get("we_shared");

	replaced.webhook.shutdown();
	replaced.darajaFn.shutdown();

	expect(current.webhook.get("we_shared")).toBe(currentBreaker);
	await expect(currentBreaker.fire(async () => "delivered")).resolves.toBe(
		"delivered",
	);
	current.webhook.shutdown();
	current.darajaFn.shutdown();
});

test("the webhook breaker map never holds more than its limit and shuts down the least recently used breaker", async () => {
	const breakers = createWebhookCircuitBreakers({ limit: 3 });
	const first = breakers.get("we_1");
	const second = breakers.get("we_2");
	breakers.get("we_3");
	expect(breakers.get("we_1")).toBe(first);

	for (let index = 4; index <= 50; index++) {
		breakers.get(`we_${index}`);
		expect(breakers.size).toBe(3);
	}

	expect(second.isShutdown).toBe(true);
	expect(first.isShutdown).toBe(true);
	const fresh = breakers.get("we_1");
	expect(fresh).not.toBe(first);
	expect(fresh.isShutdown).toBe(false);
	await expect(fresh.fire(async () => "delivered")).resolves.toBe("delivered");
	expect(breakers.size).toBe(3);
	breakers.shutdown();
	expect(breakers.size).toBe(0);
});

test("a webhook breaker idle past the idle window is shut down on the next lookup", () => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date("2026-11-09T10:00:00Z"));
	const breakers = createWebhookCircuitBreakers();
	const idle = breakers.get("we_deleted");
	const active = breakers.get("we_active");

	vi.setSystemTime(
		new Date(Date.parse("2026-11-09T10:00:00Z") + WEBHOOK_BREAKER_IDLE_MS - 1),
	);
	expect(breakers.get("we_active")).toBe(active);
	vi.setSystemTime(
		new Date(Date.parse("2026-11-09T10:00:00Z") + WEBHOOK_BREAKER_IDLE_MS),
	);
	breakers.get("we_other");

	expect(breakers.size).toBe(2);
	expect(idle.isShutdown).toBe(true);
	expect(active.isShutdown).toBe(false);
	const fresh = breakers.get("we_deleted");
	expect(fresh).not.toBe(idle);
	expect(breakers.size).toBe(3);
	breakers.shutdown();
});

test("evicting an endpoint's webhook breaker shuts it down and the next lookup creates a fresh one", () => {
	const breakers = createWebhookCircuitBreakers();
	const evicted = breakers.get("we_disabled");
	breakers.evict("we_disabled");
	breakers.evict("we_unknown");

	expect(evicted.isShutdown).toBe(true);
	expect(breakers.size).toBe(0);
	const fresh = breakers.get("we_disabled");
	expect(fresh).not.toBe(evicted);
	expect(breakers.size).toBe(1);
	breakers.shutdown();
});
