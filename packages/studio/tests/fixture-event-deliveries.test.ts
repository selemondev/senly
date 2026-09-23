import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The studio fixture's seeded events must agree with their seeded deliveries.
 *
 * Studio is verified by hand against `apps/studio-fixture`, so an event whose
 * counters claim deliveries that no `webhook_deliveries` row backs reads as a
 * lane bug on the event detail page. The SDK's worker is the reference: every
 * delivery attempt bumps `delivery_count` and exactly one of
 * `successful_deliveries` / `failed_deliveries`, stamps `last_delivered_at`
 * and `last_delivery_status`, and writes the same attempt onto its delivery
 * row. This runs the real seed script against a throwaway database and reads
 * every event back through the lane.
 */
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import type { DomainContext } from "../src/lanes/domain";
import { readEventDetail } from "../src/lanes/domain/read";

const skip = integrationUnavailableReason();

const FIXTURE_DIR = fileURLToPath(
	new URL("../../../apps/studio-fixture", import.meta.url),
);

describe.skipIf(skip !== null)("studio fixture event deliveries", () => {
	let kit: TestDatabase;
	let ctx: DomainContext;

	beforeAll(async () => {
		kit = await createTestDatabase();

		const seeded = spawnSync("bun", ["src/seed.ts"], {
			cwd: FIXTURE_DIR,
			env: { ...process.env, DATABASE_URL: kit.connectionString },
			encoding: "utf8",
		});
		if (seeded.status !== 0) {
			throw new Error(`seed failed:\n${seeded.stderr}`);
		}

		ctx = { adapter: kit.adapter, internalAdapter: kit.internalAdapter };
	}, 180_000);

	afterAll(async () => {
		await kit?.teardown();
	});

	it("backs every seeded event's counters with its delivery rows", async () => {
		const events = await kit.pool.query<{ id: string }>(
			"select id from events order by created_at",
		);
		expect(events.rows.length).toBeGreaterThan(0);

		for (const { id } of events.rows) {
			const { event, deliveries } = await readEventDetail(ctx, `evt_${id}`);
			const attempts = deliveries.reduce((sum, row) => sum + row.attempts, 0);

			expect({ id, attempts }).toEqual({ id, attempts: event.deliveryCount });
			expect({
				id,
				outcomes: event.successfulDeliveries + event.failedDeliveries,
			}).toEqual({ id, outcomes: event.deliveryCount });
			if (event.deliveryCount === 0) {
				expect({ id, at: event.lastDeliveredAt }).toEqual({ id, at: null });
				expect({ id, status: event.lastDeliveryStatus }).toEqual({
					id,
					status: null,
				});
			} else {
				expect({ id, at: event.lastDeliveredAt }).not.toEqual({ id, at: null });
				expect(["SUCCEEDED", "FAILED"]).toContain(event.lastDeliveryStatus);
			}
		}
	});
});
