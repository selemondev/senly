import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { compileSenlySchemaAtVersion } from "@/core/schema-registry";
import {
	MIGRATED_ENGINES,
	type MigratedDatabase,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import { runPendingSteps } from "../../src/migrations/run-steps";
import { readMigrationState } from "../../src/migrations/state";
import { paymentAttemptFlows } from "../../src/migrations/steps/2026-12-27-01-payment-attempt-flows";

const released = compileSenlySchemaAtVersion("2026-11-26");

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"provider checkout flows on %s",
	(engine) => {
		let db: MigratedDatabase;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, released);
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("preserves previous attempts and only records the release after both new flows work", async () => {
			const customer = randomUUID();
			const intent = randomUUID();
			await db.insert("customers", {
				id: customer,
				email: customer + "@example.org",
				first_name: "Buyer",
			});
			await db.insert("payment_intents", {
				id: intent,
				customer_id: customer,
				amount: 750,
				currency: "KES",
				status: "PROCESSING",
			});
			const attempt = (flow: string) =>
				db.insert("payment_attempts", {
					id: randomUUID(),
					payment_intent_id: intent,
					provider: "gateway",
					network: "test",
					account: "merchant",
					flow,
					status: "SUPERSEDED",
					amount: 750,
					currency: "KES",
					asset_id: "KES",
					asset_symbol: "KES",
					asset_decimals: 2,
					asset_unit: "KES",
					asset_amount: "750",
				});
			await attempt("PUSH_PROMPT");
			await attempt("PAYER_TRANSFER");
			await attempt("UNSOLICITED");
			await expect(attempt("HOSTED")).rejects.toThrow();
			await expect(attempt("POPUP")).rejects.toThrow();

			const record = () =>
				runPendingSteps(
					{
						query: db.query,
						dialect: db.dialect,
						steps: [paymentAttemptFlows],
						schemaTables: new Set(["payment_attempts"]),
						rerun: "senly migrate",
					},
					"after_diff",
				);
			await expect(record()).rejects.toThrow(/payment-attempt-flows/);
			const plan = await db.plan();
			expect(plan.refusals).toEqual([]);
			await db.apply(plan);
			expect(await record()).toEqual([paymentAttemptFlows.id]);
			expect((await readMigrationState(db.query, db.dialect)).version).toBe(
				"2026-12-27-01-payment-attempt-flows",
			);
			await attempt("HOSTED");
			await attempt("POPUP");
			await expect(attempt("UNSUPPORTED")).rejects.toThrow();
			const rows = await db.select("payment_attempts", {
				payment_intent_id: intent,
			});
			expect(rows.map((row) => row.flow).sort()).toEqual([
				"HOSTED",
				"PAYER_TRANSFER",
				"POPUP",
				"PUSH_PROMPT",
				"UNSOLICITED",
			]);
			expect(await record()).toEqual([]);
			expect((await db.plan()).upToDate).toBe(true);
		}, 300_000);
	},
);
