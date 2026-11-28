import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import { pendingSteps, runPendingSteps } from "../../src/migrations/run-steps";
import { attemptPayerPhones } from "../../src/migrations/steps/2026-11-28-02-attempt-payer-phones";

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"2026-11-28-02-attempt-payer-phones after_diff step on %s",
	(engine) => {
		let db: MigratedDatabase;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout([]));
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("drops the plus from +254 phone payers on payment attempts, leaves other payers alone, and plans nothing on a second migrate", async () => {
			const at = new Date("2026-11-27T09:00:00.000Z");
			const customerId = randomUUID();
			await db.insert("customers", {
				id: customerId,
				email: `payer-phones-${customerId}@example.com`,
				first_name: "Payer",
				balance: 0,
				created_at: at,
				updated_at: at,
			});
			const intentId = randomUUID();
			await db.insert("payment_intents", {
				id: intentId,
				customer_id: customerId,
				amount: 4_200,
				currency: "KES",
				status: "PROCESSING",
				created_at: at,
				updated_at: at,
			});

			const attempt = async (
				payerType: string | null,
				payer: string | null,
			) => {
				const id = randomUUID();
				await db.insert("payment_attempts", {
					id,
					payment_intent_id: intentId,
					provider: "DARAJA",
					network: "mpesa",
					account: "600000",
					flow: "PUSH_PROMPT",
					status: "SUPERSEDED",
					payer_type: payerType,
					payer_identifier: payer,
					amount: 4_200,
					currency: "KES",
					asset_id: "KES",
					asset_symbol: "KES",
					asset_decimals: 2,
					asset_unit: "KES",
					asset_amount: "4200",
					asset_offset: "0",
					asset_amount_received: "0",
					created_at: at,
					updated_at: at,
				});
				return id;
			};

			const plusPrefixed = await attempt("phone", "+254708374149");
			const normalized = await attempt("phone", "254708374149");
			const foreign = await attempt("phone", "+2547083741490");
			const address = await attempt("address", "+254000000000");
			const removed = await attempt(null, null);

			expect(await attemptPayerPhones.isApplied(db.query, db.dialect)).toBe(
				false,
			);
			const runContext = {
				query: db.query,
				dialect: db.dialect,
				steps: [attemptPayerPhones],
				schemaTables: new Set(attemptPayerPhones.tables),
				rerun: "npx @senly/cli migrate",
			};
			expect(await runPendingSteps(runContext, "after_diff")).toEqual([
				attemptPayerPhones.id,
			]);
			expect(await attemptPayerPhones.isApplied(db.query, db.dialect)).toBe(
				true,
			);

			const payerOf = async (id: string) =>
				(await db.select("payment_attempts", { id }))[0]?.payer_identifier;
			expect({
				plusPrefixed: await payerOf(plusPrefixed),
				normalized: await payerOf(normalized),
				foreign: await payerOf(foreign),
				address: await payerOf(address),
				removed: await payerOf(removed),
			}).toEqual({
				plusPrefixed: "254708374149",
				normalized: "254708374149",
				foreign: "+2547083741490",
				address: "+254000000000",
				removed: null,
			});
			expect(await pendingSteps(runContext)).toEqual([]);
		});
	},
);
