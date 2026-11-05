import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const ROWS = 20_000;

type QueryArg = string | { text: string; values?: unknown[] };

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

		const planOfListQuery = async (
			list: () => Promise<unknown>,
		): Promise<string> => {
			const query = vi.spyOn(database.pool, "query");
			let calls: unknown[][];
			try {
				await list();
			} finally {
				calls = [...query.mock.calls];
				query.mockRestore();
			}
			const sent = calls
				.map(([arg, values]) => {
					const call = arg as QueryArg;
					return typeof call === "string"
						? { text: call, values: values as unknown[] | undefined }
						: { text: call.text, values: (values ?? call.values) as unknown[] };
				})
				.filter(
					({ text }) =>
						text.includes('from "usage_events"') && text.includes("order by"),
				);
			expect(sent).toHaveLength(1);
			const [{ text, values }] = sent as [{ text: string; values?: unknown[] }];
			const { rows } = await database.pool.query<{ "QUERY PLAN": string }>(
				`explain ${text}`,
				values,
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
