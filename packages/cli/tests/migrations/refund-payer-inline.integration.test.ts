import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import { runPendingSteps } from "../../src/migrations/run-steps";
import { refundPayerInline } from "../../src/migrations/steps/2026-11-28-12-refund-payer-inline";

const CREATE_REFUND_PARTIES = {
	postgres: `create table "refund_parties" ("id" uuid primary key, "refund_id" uuid not null references "refunds" ("id"), "role" varchar(32) not null, "payer_type" varchar(32) not null, "payer_identifier" varchar(255) not null, "payer_hash" varchar(64), "created_at" timestamp(6) with time zone not null default now())`,
	mysql:
		"create table `refund_parties` (`id` varchar(36) character set ascii collate ascii_bin primary key, `refund_id` varchar(36) character set ascii collate ascii_bin not null, `role` varchar(32) character set utf8mb4 collate utf8mb4_0900_bin not null, `payer_type` varchar(32) character set utf8mb4 collate utf8mb4_0900_bin not null, `payer_identifier` varchar(255) character set utf8mb4 collate utf8mb4_0900_bin not null, `payer_hash` varchar(64) character set utf8mb4 collate utf8mb4_0900_bin, `created_at` datetime(6) not null default current_timestamp(6), foreign key (`refund_id`) references `refunds` (`id`))",
} as const;

const WALLET = "0x52908400098527886E0F7030069857D2E4169EE7";
const HASH = "a".repeat(64);

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"the refund payer inline step on %s",
	(engine) => {
		let db: MigratedDatabase;
		const dialect = engine === "postgres:16" ? "postgres" : "mysql";
		const customerId = randomUUID();
		const intentId = randomUUID();
		const paidRefundId = randomUUID();
		const cardRefundId = randomUUID();

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout([]));
			await db.query(CREATE_REFUND_PARTIES[dialect]);
			await db.insert("customers", {
				id: customerId,
				email: `refund-payer-${customerId.slice(0, 8)}@example.com`,
				first_name: "Amina",
				phone_number: "+254700400001",
			});
			await db.insert("payment_intents", {
				id: intentId,
				customer_id: customerId,
				amount: 10_000,
				currency: "USD",
				status: "SUCCEEDED",
				completed_at: new Date("2026-11-20T10:00:00Z"),
				idempotency_key: `idem-${intentId}`,
			});
			for (const [id, status] of [
				[paidRefundId, "SUCCEEDED"],
				[cardRefundId, "FAILED"],
			] as const) {
				await db.insert("refunds", {
					id,
					payment_intent_id: intentId,
					customer_id: customerId,
					provider: "base",
					amount: 5_000,
					currency: "USD",
					status,
					succeeded_at:
						status === "SUCCEEDED" ? new Date("2026-11-26T10:00:00Z") : null,
					failed_at:
						status === "FAILED" ? new Date("2026-11-26T09:00:00Z") : null,
					reason: "REQUESTED_BY_CUSTOMER",
					idempotency_key: `ref-${id}`,
				});
			}
			await db.insert("refund_parties", {
				id: randomUUID(),
				refund_id: paidRefundId,
				role: "destination",
				payer_type: "address",
				payer_identifier: WALLET,
				payer_hash: HASH,
			});
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("copies the destination onto its succeeded refund, drops refund_parties, and changes nothing on a second run", async () => {
			const run = () =>
				runPendingSteps(
					{
						query: db.query,
						dialect,
						steps: [refundPayerInline],
						schemaTables: new Set(["refunds"]),
						rerun: "npx @senly/cli migrate",
					},
					"after_diff",
				);
			expect(await refundPayerInline.isApplied(db.query, dialect)).toBe(false);

			expect(await run()).toEqual([refundPayerInline.id]);

			expect(await refundPayerInline.isApplied(db.query, dialect)).toBe(true);
			const [paid] = await db.select("refunds", { id: paidRefundId });
			expect(paid).toMatchObject({
				payer_type: "address",
				payer_identifier: WALLET,
				payer_hash: HASH,
				payer_removed_at: null,
			});
			const [card] = await db.select("refunds", { id: cardRefundId });
			expect(card).toMatchObject({
				payer_type: null,
				payer_identifier: null,
				payer_hash: null,
			});
			expect(await run()).toEqual([]);
		}, 300_000);
	},
);
