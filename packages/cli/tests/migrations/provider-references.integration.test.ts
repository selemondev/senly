import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { compileSenlySchemaAtVersion } from "@/core/schema-registry";
import {
	MIGRATED_ENGINES,
	startMigratedDatabase,
	classifyRefusal,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import { runPendingSteps } from "../../src/migrations/run-steps";
import { readMigrationState } from "../../src/migrations/state";
import { providerReferences } from "../../src/migrations/steps/2026-12-27-03-provider-references";

const previous = compileSenlySchemaAtVersion("2026-11-26");
describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"refund, payout and transaction reference ownership on %s",
	(engine) => {
		it("preserves existing records and enforces one use per provider in each table", async () => {
			const db = await startMigratedDatabase(engine, previous);
			try {
				const customer = randomUUID();
				const intent = randomUUID();
				await db.insert("customers", {
					id: customer,
					first_name: "Buyer",
					email: customer + "@example.org",
				});
				await db.insert("payment_intents", {
					id: intent,
					customer_id: customer,
					amount: 1000,
					currency: "KES",
					status: "PROCESSING",
				});
				const reference = "same-transaction";
				const addPayment = (provider: string) =>
					db.insert("transactions", {
						id: randomUUID(),
						customer_id: customer,
						payment_intent_id: intent,
						amount: 500,
						currency: "KES",
						provider,
						provider_reference: reference,
						status: "COMPLETED",
					});
				await addPayment("first");
				const addPayout = (provider: string) =>
					db.insert("payouts", {
						id: randomUUID(),
						customer_id: customer,
						amount: 500,
						currency: "KES",
						provider,
						recipient_identifier: "254700000001",
						originator_conversation_id: randomUUID(),
						provider_reference: reference,
						status: "SUCCEEDED",
						succeeded_at: new Date(),
					});
				await addPayout("first");
				const insert = (
					provider: string,
					reason: string,
					provider_reference: string | null = reference,
				) =>
					db.insert("refunds", {
						id: randomUUID(),
						customer_id: customer,
						payment_intent_id: intent,
						amount: 100,
						currency: "KES",
						provider,
						provider_reference,
						reason,
						status: "SUCCEEDED",
						succeeded_at: new Date(),
					});
				await insert("first", "EXTERNAL_REVERSAL");
				const original = await db.select("refunds", { provider: "first" });
				const run = () =>
					runPendingSteps(
						{
							query: db.query,
							dialect: db.dialect,
							steps: [providerReferences],
							schemaTables: new Set(["refunds", "transactions", "payouts"]),
							rerun: "senly migrate",
						},
						"after_diff",
					);
				await expect(run()).rejects.toThrow(/provider-references/);
				expect(
					await insert("second", "EXTERNAL_REVERSAL").catch(classifyRefusal),
				).toMatchObject({ kind: "unique" });
				const plan = await db.plan();
				expect(plan.refusals).toEqual([]);
				await db.apply(plan);
				if (db.dialect === "mysql")
					await db.query(
						"create index senly_refunds_external_reversal_reference_idx on refunds(amount)",
					);
				expect(await run()).toEqual([providerReferences.id]);
				expect((await readMigrationState(db.query, db.dialect)).version).toBe(
					providerReferences.id,
				);
				expect(await run()).toEqual([]);
				expect(await providerReferences.isApplied(db.query, db.dialect)).toBe(
					true,
				);
				expect((await db.plan()).upToDate).toBe(true);
				const [after] = await db.select("refunds", { provider: "first" });
				expect(after).toMatchObject({
					id: original[0]!.id,
					provider_reference: reference,
					currency: "KES",
					amount: original[0]!.amount,
					status: "SUCCEEDED",
				});
				await addPayout("second");
				expect(await addPayout("first").catch(classifyRefusal)).toMatchObject({
					kind: "unique",
				});
				await addPayment("second");
				expect(await addPayment("first").catch(classifyRefusal)).toMatchObject({
					kind: "unique",
				});
				const first = await db.internal.findTransactionByProviderReference({
					provider: "first",
					reference,
				});
				const second = await db.internal.findTransactionByProviderReference({
					provider: "second",
					reference,
				});
				expect(first?.id).toBeDefined();
				expect(second?.id).toBeDefined();
				expect(first?.id).not.toBe(second?.id);
				expect(
					await db.internal.findTransactionByProviderReference({
						provider: "missing",
						reference,
					}),
				).toBeNull();
				await insert("second", "EXTERNAL_REVERSAL");
				await insert("third", "OTHER");
				expect(
					await insert("first", "OTHER").catch(classifyRefusal),
				).toMatchObject({ kind: "unique" });
				expect(
					await insert("third", "EXTERNAL_REVERSAL").catch(classifyRefusal),
				).toMatchObject({ kind: "unique" });
				await insert("third", "OTHER", null);
				await insert("third", "OTHER", null);
			} finally {
				await db.teardown();
			}
		}, 300000);
	},
);
