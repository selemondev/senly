/**
 * Mutation-guard triggers — real-Postgres smoke check (Phase 2 de-risking).
 *
 * Stands up a throwaway Postgres via the pg-harness, applies the generated
 * `src/generated/sql/pg/triggers.sql` on top of the harness schema, and proves
 * the trigger DDL actually applies and FIRES:
 *
 *   - immutable table (`ledger_entries`): UPDATE and DELETE both rejected;
 *   - undeletable table (`events`): DELETE rejected, but a benign
 *     delivery-counter UPDATE still SUCCEEDS (undeletable ≠ immutable);
 *   - freeze table (`payment_intents`): UPDATE of a terminal (`SUCCEEDED`) row
 *     rejected, while updating a non-terminal (`PROCESSING`) row succeeds.
 *
 * Every rejection is asserted to carry the dedicated SQLSTATE `ST001` and the
 * `senly_immutability_violation: ...` MESSAGE_TEXT (Phase 3 maps on both).
 * This is a minimal smoke check; Phase 4 expands it into the full suite.
 *
 *   node --import tsx --test src/core/immutability/mutation-guards.integration.test.ts
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
	MUTATION_GUARD_MESSAGE_PREFIX,
	MUTATION_GUARD_SQLSTATE,
} from "@senly/schema/engine";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

const here = dirname(fileURLToPath(import.meta.url));
const TRIGGERS_SQL_PATH = join(
	here,
	"..",
	"..",
	"generated",
	"sql",
	"pg",
	"triggers.sql",
);

/**
 * Run a statement expected to be rejected by a mutation guard and assert it
 * carries the dedicated SQLSTATE + message contract.
 */
const assertGuardRejects = async (
	kit: TestDatabase,
	run: () => Promise<unknown>,
	expected: { table: string; op: "UPDATE" | "DELETE"; guard: string },
): Promise<void> => {
	try {
		await run();
		assert.fail(
			`expected mutation guard to reject ${expected.op} on ${expected.table}`,
		);
	} catch (error) {
		const pgError = error as { code?: string; message?: string };
		assert.equal(
			pgError.code,
			MUTATION_GUARD_SQLSTATE,
			`expected SQLSTATE ${MUTATION_GUARD_SQLSTATE}, got ${pgError.code} (${pgError.message})`,
		);
		assert.ok(
			pgError.message?.startsWith(MUTATION_GUARD_MESSAGE_PREFIX),
			`expected message to start with "${MUTATION_GUARD_MESSAGE_PREFIX}", got "${pgError.message}"`,
		);
		assert.equal(
			pgError.message,
			`${MUTATION_GUARD_MESSAGE_PREFIX}: table=${expected.table} op=${expected.op} guard=${expected.guard}`,
		);
	}
};

describe(
	"mutation-guard triggers (real Postgres)",
	{
		skip: skip ?? false,
	},
	() => {
		let kit: TestDatabase;

		before(async () => {
			kit = await createTestDatabase();
			// Apply the generated trigger layer on top of the harness schema — the
			// same artifact migrate.ts reconciles in production.
			const triggersSql = readFileSync(TRIGGERS_SQL_PATH, "utf8");
			await kit.pool.query(triggersSql);
		});

		after(async () => {
			await kit?.teardown();
		});

		it("rejects UPDATE and DELETE on ledger_entries (immutable)", async () => {
			const id = randomUUID();
			await kit.pool.query(
				`insert into "ledger_entries"
           ("id","entry_group_id","account","direction","amount","source_type","source_id")
         values ($1,$2,'REVENUE','CREDIT',100,'test','src-1')`,
				[id, randomUUID()],
			);

			await assertGuardRejects(
				kit,
				() =>
					kit.pool.query(
						`update "ledger_entries" set "amount" = 200 where "id" = $1`,
						[id],
					),
				{ table: "ledger_entries", op: "UPDATE", guard: "immutable" },
			);

			await assertGuardRejects(
				kit,
				() =>
					kit.pool.query(`delete from "ledger_entries" where "id" = $1`, [id]),
				{ table: "ledger_entries", op: "DELETE", guard: "immutable" },
			);

			// The insert must still be present (both mutations rolled back).
			const { rows } = await kit.pool.query(
				`select "amount" from "ledger_entries" where "id" = $1`,
				[id],
			);
			assert.equal(rows.length, 1);
			assert.equal(rows[0].amount, 100);
		});

		it("rejects DELETE but allows a delivery-counter UPDATE on events (undeletable)", async () => {
			const id = randomUUID();
			await kit.pool.query(
				`insert into "events"
           ("id","type","data","api_version","idempotency_key")
         values ($1,'payment_intent.succeeded','{}'::jsonb,'2026-08-27',$2)`,
				[id, `idem-${id}`],
			);

			await assertGuardRejects(
				kit,
				() => kit.pool.query(`delete from "events" where "id" = $1`, [id]),
				{ table: "events", op: "DELETE", guard: "undeletable" },
			);

			// A live bookkeeping UPDATE must SUCCEED (undeletable ≠ immutable).
			await kit.pool.query(
				`update "events"
           set "delivery_count" = "delivery_count" + 1,
               "successful_deliveries" = "successful_deliveries" + 1
         where "id" = $1`,
				[id],
			);
			const { rows } = await kit.pool.query(
				`select "delivery_count" from "events" where "id" = $1`,
				[id],
			);
			assert.equal(rows[0].delivery_count, 1);
		});

		it("freezes a terminal payment_intent but allows a non-terminal update", async () => {
			const customerId = randomUUID();
			await kit.pool.query(
				`insert into "customers" ("id","first_name","email","updated_at")
         values ($1,'Test','test@example.com', now())`,
				[customerId],
			);

			// Terminal (SUCCEEDED) intent — must be frozen.
			const terminalId = randomUUID();
			await kit.pool.query(
				`insert into "payment_intents"
           ("id","customer_id","amount","phone_number","status","completed_at")
         values ($1,$2,500,'254700000000','SUCCEEDED', now())`,
				[terminalId, customerId],
			);

			await assertGuardRejects(
				kit,
				() =>
					kit.pool.query(
						`update "payment_intents" set "description" = 'tamper' where "id" = $1`,
						[terminalId],
					),
				{ table: "payment_intents", op: "UPDATE", guard: "freeze" },
			);

			await assertGuardRejects(
				kit,
				() =>
					kit.pool.query(`delete from "payment_intents" where "id" = $1`, [
						terminalId,
					]),
				{ table: "payment_intents", op: "DELETE", guard: "freeze" },
			);

			// Non-terminal (PROCESSING) intent — update must SUCCEED.
			const processingId = randomUUID();
			await kit.pool.query(
				`insert into "payment_intents"
           ("id","customer_id","amount","phone_number","status")
         values ($1,$2,500,'254700000000','PROCESSING')`,
				[processingId, customerId],
			);
			await kit.pool.query(
				`update "payment_intents" set "description" = 'legit' where "id" = $1`,
				[processingId],
			);
			const { rows } = await kit.pool.query(
				`select "description" from "payment_intents" where "id" = $1`,
				[processingId],
			);
			assert.equal(rows[0].description, "legit");
		});
	},
);
