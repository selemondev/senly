import { LedgerAccount, LedgerDirection } from "@senly/shared";
import { Kysely, PostgresDialect } from "kysely";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { kyselyAdapter } from "@/core/db/adapters/kysely-adapter/kysely-adapter";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const options = partialFake<SenlyOptions>({ version: "2026-11-26" });

describe.skipIf(integrationUnavailableReason() !== null)(
	"kysely adapter matches the drizzle adapter on PostgreSQL",
	() => {
		let pg: TestDatabase;
		let kysely: DBAdapter<SenlyOptions>;

		const adapters: Array<[string, () => DBAdapter<SenlyOptions>]> = [
			["drizzle pg", () => pg.adapter],
			["kysely pg", () => kysely],
		];

		beforeAll(async () => {
			pg = await createTestDatabase();
			kysely = kyselyAdapter(
				new Kysely({ dialect: new PostgresDialect({ pool: pg.pool }) }),
			)(options);
		}, 240_000);

		afterAll(async () => {
			await pg?.teardown();
		}, 60_000);

		const singleLeg = (
			adapter: DBAdapter<SenlyOptions>,
			direction: LedgerDirection,
		) => {
			const entryGroupId = uuidv7();
			return adapter
				.create({
					model: "ledger_entries",
					data: {
						entry_group_id: entryGroupId,
						account: LedgerAccount.REVENUE,
						direction,
						amount: 500,
						currency: "KES",
						source_type: "manual_test",
						source_id: entryGroupId,
					},
				})
				.then(() => entryGroupId);
		};

		describe.each(adapters)("%s", (_name, adapterOf) => {
			it("reads the entire ledger group unless the caller requests a window", async () => {
				const group = uuidv7();
				await pg.pool.query(
					`insert into ledger_entries (id, entry_group_id, account, direction, amount, currency, source_type, source_id)
					 select gen_random_uuid(), $1, 'REVENUE', 'CREDIT', 1, 'KES', 'manual_test', 'large-group'
					 from generate_series(1, 101)`,
					[group],
				);
				const adapter = adapterOf();
				const where = [{ field: "entry_group_id", value: group }];
				expect(
					await adapter.findMany({ model: "ledger_entries", where }),
				).toHaveLength(101);
				expect(
					await adapter.findMany({ model: "ledger_entries", where, limit: 10 }),
				).toHaveLength(10);
			});

			it("findMany with an empty in-list returns no rows", async () => {
				const adapter = adapterOf();
				await expect(
					adapter.findMany({
						model: "refunds",
						where: [{ field: "id", value: [], operator: "in" }],
					}),
				).resolves.toEqual([]);
			});

			it("findMany with an empty not-in-list returns every row", async () => {
				const adapter = adapterOf();
				const groups = [
					await singleLeg(adapter, LedgerDirection.DEBIT),
					await singleLeg(adapter, LedgerDirection.CREDIT),
				];
				const seeded = await adapter.findMany({
					model: "ledger_entries",
					where: [{ field: "entry_group_id", value: groups, operator: "in" }],
				});
				expect(seeded).toHaveLength(2);
				const rows = await adapter.findMany({
					model: "ledger_entries",
					where: [
						{ field: "entry_group_id", value: groups, operator: "in" },
						{ field: "id", value: [], operator: "not_in" },
					],
				});
				expect(rows).toHaveLength(2);
			});

			it("findMany with select returns only the chosen fields with their usual types", async () => {
				const adapter = adapterOf();
				const group = await singleLeg(adapter, LedgerDirection.DEBIT);

				const rows = await adapter.findMany({
					model: "ledger_entries",
					where: [{ field: "entry_group_id", value: group }],
					select: ["id", "amount", "created_at"],
				});

				expect(rows).toHaveLength(1);
				expect(rows[0]).toMatchObject({ amount: 500 });
				expect(rows[0]).not.toHaveProperty("account");
				expect(rows[0]).not.toHaveProperty("source_id");
				expect(rows[0]!.created_at).toBeInstanceOf(Date);
			});

			it("ledger reconciliation names every entry group that has a single leg", async () => {
				const adapter = adapterOf();
				const debitOnly = await singleLeg(adapter, LedgerDirection.DEBIT);
				const creditOnly = await singleLeg(adapter, LedgerDirection.CREDIT);

				const flagged = (await checkLedgerConservation(adapter))
					.filter(
						(violation) =>
							violation.invariant === "I1_CONSERVATION" &&
							violation.detail === "ledger entry group has fewer than two legs",
					)
					.map(({ evidence }) =>
						evidence instanceof Object && "entryGroupId" in evidence
							? evidence.entryGroupId
							: undefined,
					);

				expect(flagged).toEqual(
					expect.arrayContaining([debitOnly, creditOnly]),
				);
			});
		});
	},
);
