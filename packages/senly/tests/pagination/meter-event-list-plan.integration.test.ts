import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const ROWS = 20_000;

describe.skipIf(integrationUnavailableReason() !== null)(
	"meter event list query plan (real PostgreSQL)",
	() => {
		let database: TestDatabase;

		beforeAll(async () => {
			database = await createTestDatabase();
			await database.pool.query(
				`insert into usage_events (id, external_customer_id, name, idempotency_key, timestamp)
				 select gen_random_uuid(), 'ext-' || (n % 50), 'api_call', 'u-' || n,
				        timestamptz '2026-01-01' + n * interval '1 second'
				 from generate_series(1, ${ROWS}) as n`,
			);
			await database.pool.query("analyze usage_events");
		}, 120_000);

		afterAll(async () => {
			await database?.teardown();
		}, 60_000);

		const planOfListQuery = async <T>(
			list: () => Promise<T>,
		): Promise<string> => {
			const query = vi.spyOn(database.pool, "query");
			let calls: unknown[][];
			try {
				await list();
			} finally {
				calls = [...query.mock.calls];
				query.mockRestore();
			}
			const sent: { text: string; values?: unknown[] }[] = [];
			for (const [arg, rawValues] of calls) {
				const values = Array.isArray(rawValues) ? rawValues : undefined;
				let text: string;
				let boundValues = values;
				if (Object.prototype.toString.call(arg) === "[object String]") {
					text = String(arg);
				} else if (arg instanceof Object && "text" in arg) {
					// SAFETY: pg Pool.query's object overload carries `{ text: string; values?: unknown[] }`.
					const config = arg as { text: string; values?: unknown[] };
					text = config.text;
					boundValues = values ?? config.values;
				} else {
					continue;
				}
				if (text.includes('from "usage_events"') && text.includes("order by")) {
					sent.push({ text, values: boundValues });
				}
			}
			expect(sent).toHaveLength(1);
			const first = sent[0];
			if (!first) throw new Error("expected one usage_events list query");
			const { rows } = await database.pool.query<{ "QUERY PLAN": string }>(
				`explain ${first.text}`,
				first.values,
			);
			return rows.map((row) => row["QUERY PLAN"]).join("\n");
		};

		it(`reads the first page of ${ROWS} meter events through an index, not a table scan`, async () => {
			const plan = await planOfListQuery(() =>
				database.internalAdapter.listUsageEvents(100),
			);
			expect(plan).toContain("usage_events_timestamp_id_idx");
			expect(plan).not.toContain("Seq Scan");
		}, 60_000);

		it(`reads a page after a cursor in ${ROWS} meter events through an index`, async () => {
			const first = await database.internalAdapter.listUsageEvents(100);
			const cursor = first.data.at(-1)?.id;
			expect(cursor).toEqual(expect.any(String));
			const plan = await planOfListQuery(() =>
				database.internalAdapter.listUsageEvents(100, cursor),
			);
			expect(plan).toContain("usage_events_timestamp_id_idx");
			expect(plan).not.toContain("Seq Scan");
		}, 60_000);
	},
);
