import { describe, expect, it } from "vitest";

import { integrationUnavailableReason } from "@/test-support/pg-harness";

import { sweepPrompts } from "./sweep-prompts";

describe.skipIf(integrationUnavailableReason() !== null)(
	"lost callback recovery on PostgreSQL and Redis",
	() => {
		const { merchant, sent, poll } = sweepPrompts();
		it("keeps the full external reference in storage and in the status query", async () => {
			const h = merchant();
			const reference = "ws_CO_191220191020363925";
			const { id } = await sent(reference);
			const attempts = await h.db.internal.findLatestPaymentAttempts([id]);
			expect(attempts.get(id)?.provider_reference).toBe(reference);
			expect(await poll()).toMatchObject({ due: 1, errors: 0 });
			expect(h.queried).toEqual([reference]);
		});
		it("reaches a payment behind 100 older intents without a provider reference", async () => {
			const h = merchant();
			for (let i = 0; i < 100; i++) await h.createIntent("+254711111111");
			await sent("ws_CO_lost", 10);
			expect(await poll()).toMatchObject({ due: 1, enqueued: 1, errors: 0 });
			expect(h.queried).toEqual(["ws_CO_lost"]);
		}, 60000);
	},
);
