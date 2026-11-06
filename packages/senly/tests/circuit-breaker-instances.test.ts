import { expect, test } from "vitest";

import { createProviderCircuitBreakers } from "@/core/circuit-breaker";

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
