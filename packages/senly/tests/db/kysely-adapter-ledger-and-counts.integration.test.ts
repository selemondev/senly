import { LedgerAccount, LedgerDirection } from "@senly/shared";
import { Kysely, PostgresDialect } from "kysely";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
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
	"kysely adapter ledger reconciliation, empty in-lists and update counts",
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

		const post = async (
			adapter: DBAdapter<SenlyOptions>,
			legs: Array<{ direction: LedgerDirection; amount: number }>,
		) => {
			const entryGroupId = uuidv7();
			for (const leg of legs) {
				await adapter.create({
					model: "ledger_entries",
					data: {
						entry_group_id: entryGroupId,
						account:
							leg.direction === LedgerDirection.DEBIT
								? LedgerAccount.PROVIDER_CLEARING
								: LedgerAccount.REVENUE,
						direction: leg.direction,
						amount: leg.amount,
						currency: "KES",
						provider: leg.direction === LedgerDirection.DEBIT ? "DARAJA" : null,
						source_type: "manual_test",
						source_id: entryGroupId,
					},
				});
			}
			return entryGroupId;
		};

		const flaggedGroups = async (adapter: DBAdapter<SenlyOptions>) =>
			(await checkLedgerConservation(adapter)).flatMap(({ evidence }) =>
				evidence && typeof evidence === "object" && "entryGroupId" in evidence
					? [String(evidence.entryGroupId)]
					: [],
			);

		const seedCustomers = async (
			adapter: DBAdapter<SenlyOptions>,
			count: number,
		) => {
			const internal = createInternalAdapter(adapter);
			const ids: string[] = [];
			for (let n = 0; n < count; n++) {
				const customer = await internal.createCustomer({
					email: `kysely-${uuidv7()}@example.com`,
					first_name: "Akinyi",
				});
				ids.push(customer.id.replace(/^cus_/, ""));
			}
			return ids;
		};

		describe.each(adapters)("%s", (_name, adapterOf) => {
			it("ledger reconciliation flags a group whose debits and credits differ and passes a balanced one", async () => {
				const adapter = adapterOf();
				const balanced = await post(adapter, [
					{ direction: LedgerDirection.DEBIT, amount: 500 },
					{ direction: LedgerDirection.CREDIT, amount: 500 },
				]);
				const lopsided = await post(adapter, [
					{ direction: LedgerDirection.DEBIT, amount: 500 },
					{ direction: LedgerDirection.CREDIT, amount: 300 },
				]);

				const flagged = await flaggedGroups(adapter);

				expect(flagged).toContain(lopsided);
				expect(flagged).not.toContain(balanced);
			});

			it("count with an empty in-list is 0 and with an empty not_in-list counts every row", async () => {
				const adapter = adapterOf();
				await seedCustomers(adapter, 2);
				const total = await adapter.count({ model: "customers" });

				const none = await adapter.count({
					model: "customers",
					where: [{ field: "id", value: [], operator: "in" }],
				});
				const all = await adapter.count({
					model: "customers",
					where: [{ field: "id", value: [], operator: "not_in" }],
				});

				expect({ none, all }).toEqual({ none: 0, all: total });
				expect(total).toBeGreaterThanOrEqual(2);
			});

			it("updateMany with an empty in-list changes nothing and reports 0", async () => {
				const adapter = adapterOf();
				const [id] = await seedCustomers(adapter, 1);
				if (!id) throw new Error("no customer seeded");

				const changed = await adapter.updateMany({
					model: "customers",
					where: [{ field: "id", value: [], operator: "in" }],
					update: { first_name: "Untouched" },
				});

				expect(changed).toBe(0);
				expect(
					await adapter.count({
						model: "customers",
						where: [
							{ field: "id", value: id },
							{ field: "first_name", value: "Untouched" },
						],
					}),
				).toBe(0);
			});

			it("deleteMany with an empty in-list deletes nothing and reports 0", async () => {
				const adapter = adapterOf();
				await seedCustomers(adapter, 1);
				const before = await adapter.count({ model: "customers" });

				const removed = await adapter.deleteMany({
					model: "customers",
					where: [{ field: "id", value: [], operator: "in" }],
				});

				expect(removed).toBe(0);
				expect(await adapter.count({ model: "customers" })).toBe(before);
			});

			it("updateMany reports only the rows that matched: 2 of 3 ids, then none", async () => {
				const adapter = adapterOf();
				const ids = await seedCustomers(adapter, 3);

				const matched = await adapter.updateMany({
					model: "customers",
					where: [{ field: "id", value: ids.slice(0, 2), operator: "in" }],
					update: { first_name: "Achieng" },
				});
				const unmatched = await adapter.updateMany({
					model: "customers",
					where: [{ field: "id", value: uuidv7() }],
					update: { first_name: "Achieng" },
				});

				expect({ matched, unmatched }).toEqual({ matched: 2, unmatched: 0 });
				expect(
					await adapter.count({
						model: "customers",
						where: [
							{ field: "id", value: ids, operator: "in" },
							{ field: "first_name", value: "Achieng" },
						],
					}),
				).toBe(2);
			});
		});
	},
);
