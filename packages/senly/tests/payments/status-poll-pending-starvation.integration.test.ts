import { Pool } from "pg";
import { describe, expect, test, vi } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { handleAttemptSweep } from "@/core/queue/workers/neutral-payment-jobs";
import { integrationUnavailableReason } from "@/test-support/pg-harness";

import { sweepPrompts } from "./sweep-prompts";

describe.skipIf(integrationUnavailableReason() !== null)(
	"payment check pages on PostgreSQL and Redis",
	() => {
		const { merchant, sent, poll } = sweepPrompts();
		test("100 pending prompts leave the next page free for the newer payment", async () => {
			const h = merchant();
			for (let i = 0; i < 100; i++) await sent("ws_CO_pending_" + i, 120 - i);
			await sent("ws_CO_newer", 10);
			expect(await poll()).toMatchObject({ due: 100, errors: 0 });
			expect(new Set(h.queried).size).toBe(100);
			expect(h.queried).not.toContain("ws_CO_newer");
			h.queried.length = 0;
			expect(await poll()).toMatchObject({ due: 1, errors: 0 });
			expect(h.queried).toEqual(["ws_CO_newer"]);
		}, 120000);
		test("the sweep queues a page without fetching every payment again", async () => {
			const h = merchant();
			const ids: string[] = [];
			for (let i = 0; i < 3; i++)
				ids.push(stripPrefix((await sent("ws_CO_page_" + i, 30 - i)).id));
			if (!(h.db.pool instanceof Pool))
				throw new Error("Expected a PostgreSQL pool");
			const queries = vi.spyOn(h.db.pool, "query");
			try {
				expect(
					await handleAttemptSweep(h.db.internal, h.queues, 3),
				).toMatchObject({ due: 3, enqueued: 3 });
				expect(
					queries.mock.calls
						.map((call) => JSON.stringify(call))
						.filter((text) => ids.some((id) => text.includes(id))),
				).toEqual([]);
			} finally {
				queries.mockRestore();
			}
		});
	},
);
