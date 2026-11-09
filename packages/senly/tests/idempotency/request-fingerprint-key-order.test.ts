import { afterEach, describe, expect, test, vi } from "vitest";

import { hashIdempotencyRequest } from "@/core/idempotency";

describe("idempotency request fingerprint", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	test("one metadata object fingerprints the same whatever order its keys arrive in", () => {
		const composed = "\u00e9";
		const decomposed = "e\u0301";

		const first = hashIdempotencyRequest({
			payment_intent_id: "pi_01923f3a-7c2e-7000-8000-000000000071",
			metadata: { [composed]: "cafe", [decomposed]: "creme" },
		});
		const retried = hashIdempotencyRequest({
			payment_intent_id: "pi_01923f3a-7c2e-7000-8000-000000000071",
			metadata: { [decomposed]: "creme", [composed]: "cafe" },
		});

		expect(retried).toBe(first);
	});

	test("one request fingerprints the same on a server whose LANG is et_EE.UTF-8", () => {
		const body = {
			payment_intent_id: "pi_01923f3a-7c2e-7000-8000-000000000071",
			amount: 10_000,
			metadata: { tier: "gold", zone: "nairobi" },
		};
		const onEnglishServer = hashIdempotencyRequest(body);

		const compare = String.prototype.localeCompare;
		vi.spyOn(String.prototype, "localeCompare").mockImplementation(function (
			this: string,
			that: string,
		) {
			return compare.call(this, that, "et-EE");
		});
		const onEstonianServer = hashIdempotencyRequest(body);

		expect(onEstonianServer).toBe(onEnglishServer);
	});
});
