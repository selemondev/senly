import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Studio is checked by hand against the fixture, so event counters must match their delivery rows the way the SDK worker writes them.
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

	// One detail read per seeded event; several hundred of them outrun the default 5s under a full parallel run.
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
	}, 60_000);
});
