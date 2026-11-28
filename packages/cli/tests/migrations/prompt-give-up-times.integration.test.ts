import { randomUUID } from "node:crypto";

import { Currency } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import { runPendingSteps } from "../../src/migrations/run-steps";
import { promptGiveUpTimes } from "../../src/migrations/steps/2026-11-28-06-prompt-give-up-times";

const CREATED_AT = new Date("2026-11-20T08:00:00.000Z");
const KEPT_EXPIRY = new Date("2026-11-20T08:02:00.000Z");

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"the prompt give-up times step on %s",
	(engine) => {
		let db: MigratedDatabase;
		const dialect = engine === "postgres:16" ? "postgres" : "mysql";
		const ids = {
			bare: randomUUID(),
			expiring: randomUUID(),
			transfer: randomUUID(),
		};

		const insertAttempt = async (
			id: string,
			flow: string,
			expiresAt: Date | null,
		) => {
			const customer = await db.internal.createCustomer({
				email: `prompt-${randomUUID()}@example.com`,
				first_name: "Njeri",
			});
			const intent = await db.internal.createPaymentIntent({
				customer_id: customer.id,
				amount: 1_000,
				currency: Currency.KES,
			});
			await db.insert("payment_attempts", {
				id,
				payment_intent_id: stripPrefix(intent.id),
				provider: "DARAJA",
				network: "mpesa",
				account: "174379",
				flow,
				status: "FAILED",
				amount: 1_000,
				currency: "KES",
				asset_id: "kes",
				asset_symbol: "KES",
				asset_decimals: 2,
				asset_unit: "KES",
				asset_amount: "1000",
				expires_at: expiresAt,
				watch_until: null,
				created_at: CREATED_AT,
				updated_at: CREATED_AT,
			});
		};

		const windowOf = async (id: string) => {
			const [row] = await db.select("payment_attempts", { id });
			return {
				expires_at: row?.expires_at
					? new Date(String(row.expires_at)).toISOString()
					: null,
				watch_until: row?.watch_until
					? new Date(String(row.watch_until)).toISOString()
					: null,
			};
		};

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout([]));
			await insertAttempt(ids.bare, "PUSH_PROMPT", null);
			await insertAttempt(ids.expiring, "PUSH_PROMPT", KEPT_EXPIRY);
			await insertAttempt(ids.transfer, "PAYER_TRANSFER", null);
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("sets the Daraja give-up time on every PUSH_PROMPT attempt and leaves other flows alone", async () => {
			expect(await promptGiveUpTimes.isApplied(db.query, dialect)).toBe(false);
			expect(
				await runPendingSteps(
					{
						query: db.query,
						dialect,
						steps: [promptGiveUpTimes],
						schemaTables: new Set(["payment_attempts"]),
						rerun: "npx @senly/cli migrate",
					},
					"after_diff",
				),
			).toEqual([promptGiveUpTimes.id]);
			expect(await promptGiveUpTimes.isApplied(db.query, dialect)).toBe(true);
			expect(await windowOf(ids.bare)).toEqual({
				expires_at: "2026-11-20T08:05:00.000Z",
				watch_until: "2026-11-21T08:00:00.000Z",
			});
			expect(await windowOf(ids.expiring)).toEqual({
				expires_at: KEPT_EXPIRY.toISOString(),
				watch_until: "2026-11-21T08:00:00.000Z",
			});
			expect(await windowOf(ids.transfer)).toEqual({
				expires_at: null,
				watch_until: null,
			});
		}, 300_000);
	},
);
