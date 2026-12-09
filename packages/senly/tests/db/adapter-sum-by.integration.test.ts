import { Kysely, PostgresDialect } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { kyselyAdapter } from "@/core/db/adapters/kysely-adapter/kysely-adapter";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { DBRecord } from "@/core/types/db/db.interface";
import type { SenlyOptions } from "@/core/types/init";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const describeIntegration = integrationUnavailableReason()
	? describe.skip
	: describe;

const ADA = "00000000-0000-4000-8000-000000000001";
const BOB = "00000000-0000-4000-8000-000000000002";
const CY = "00000000-0000-4000-8000-000000000003";
const INTENT = "00000000-0000-4000-8000-0000000000a1";

const payments = [
	[ADA, 2_000_000_000, "COMPLETED"],
	[ADA, 2_000_000_000, "COMPLETED"],
	[ADA, 7, "PENDING"],
	[BOB, 150, "COMPLETED"],
	[BOB, 250, "COMPLETED"],
	[CY, 900, "FAILED"],
] as const;

describeIntegration("adapter sumBy", () => {
	let database: TestDatabase;
	let kysely: Kysely<Record<string, DBRecord>>;
	const adapters: Array<[string, () => DBAdapter<SenlyOptions>]> = [
		["drizzle", () => database.adapter],
		[
			"kysely",
			() =>
				kyselyAdapter(kysely)(
					partialFake<SenlyOptions>({ version: "2026-11-26" }),
				),
		],
	];

	beforeAll(async () => {
		database = await createTestDatabase();
		kysely = new Kysely({
			dialect: new PostgresDialect({ pool: database.pool }),
		});
	}, 120_000);

	afterAll(async () => {
		await database?.teardown();
	}, 120_000);

	beforeEach(async () => {
		await database.reset();
		for (const id of [ADA, BOB, CY]) {
			await database.pool.query(
				`insert into customers (id, first_name, email, updated_at)
				 values ($1, 'Test', $2, now())`,
				[id, `${id}@example.com`],
			);
		}
		await database.pool.query(
			`insert into payment_intents (currency, id, customer_id, amount)
			 values ('KES', $1, $2, 1)`,
			[INTENT, ADA],
		);
		for (const [index, [customer, amount, status]] of payments.entries()) {
			await database.pool.query(
				`insert into transactions
				   (currency, id, customer_id, payment_intent_id, amount, status, provider, provider_reference)
				 values ('KES', gen_random_uuid(), $1, $2, $3, $4, 'DARAJA', $5)`,
				[customer, INTENT, amount, status, `ref-${index}`],
			);
		}
	});

	describe.each(adapters)("%s", (_name, adapterOf) => {
		it("sums each group into one row, exactly past int4", async () => {
			const rows = await adapterOf().sumBy({
				model: "transactions",
				groupBy: "customer_id",
				field: "amount",
			});
			expect(
				rows.sort((a, b) => String(a.key).localeCompare(String(b.key))),
			).toEqual([
				{ key: ADA, sum: 4_000_000_007 },
				{ key: BOB, sum: 400 },
				{ key: CY, sum: 900 },
			]);
		}, 30_000);

		it("sums only the rows the where list keeps", async () => {
			const rows = await adapterOf().sumBy({
				model: "transactions",
				groupBy: "customer_id",
				field: "amount",
				where: [
					{ field: "customer_id", value: [ADA, CY], operator: "in" },
					{ field: "status", value: "COMPLETED" },
				],
			});
			expect(rows).toEqual([{ key: ADA, sum: 4_000_000_000 }]);
		}, 30_000);

		it("answers no rows when nothing matches", async () => {
			await expect(
				adapterOf().sumBy({
					model: "transactions",
					groupBy: "customer_id",
					field: "amount",
					where: [{ field: "customer_id", value: INTENT }],
				}),
			).resolves.toEqual([]);
		}, 30_000);
	});
});
