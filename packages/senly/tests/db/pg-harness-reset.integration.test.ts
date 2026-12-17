import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

describe.skipIf(integrationUnavailableReason() !== null)(
	"pg harness reset",
	() => {
		let db: TestDatabase;

		beforeAll(async () => {
			db = await createTestDatabase();
		}, 120_000);

		afterAll(async () => {
			await db?.teardown();
		});

		beforeEach(async () => {
			await db.reset();
		});

		const insertLeg = async (id: string) => {
			await db.pool.query(
				`insert into ledger_entries (id, entry_group_id, account, direction, amount, currency, source_type, source_id)
				 values ($1, $2, 'REVENUE', 'CREDIT', 100, 'KES', 'test', $3)`,
				[id, randomUUID(), id],
			);
		};

		const triggerStates = async () =>
			(
				await db.pool.query<{ name: string; enabled: string }>(
					"select tgname as name, tgenabled as enabled from pg_trigger where not tgisinternal order by tgname",
				)
			).rows;

		it("clears a guarded money table and leaves its guard refusing changes", async () => {
			const before = await triggerStates();
			await insertLeg(randomUUID());

			await db.reset();

			expect(
				(
					await db.pool.query(
						"select count(*)::int as count from ledger_entries",
					)
				).rows[0],
			).toEqual({ count: 0 });
			expect(await triggerStates()).toEqual(before);
			const id = randomUUID();
			await insertLeg(id);
			await expect(
				db.pool.query("update ledger_entries set amount = 1 where id = $1", [
					id,
				]),
			).rejects.toMatchObject({ code: "ST001" });
			await expect(
				db.pool.query("delete from ledger_entries where id = $1", [id]),
			).rejects.toMatchObject({ code: "ST001" });
			await expect(
				db.pool.query("truncate table ledger_entries"),
			).rejects.toMatchObject({ code: "ST001" });
		});

		it("restarts a serial id whose table is empty again", async () => {
			const insertLink = async () => {
				const client = await db.pool.connect();
				try {
					await client.query("set session_replication_role = replica");
					return (
						await client.query<{ id: number }>(
							"insert into discount_products (discount_id, product_id) values ($1, $2) returning id",
							[randomUUID(), randomUUID()],
						)
					).rows[0]?.id;
				} finally {
					await client.query("reset session_replication_role");
					client.release();
				}
			};
			await insertLink();
			await db.pool.query("delete from discount_products");

			await db.reset();

			expect(await insertLink()).toBe(1);
		});
	},
);
