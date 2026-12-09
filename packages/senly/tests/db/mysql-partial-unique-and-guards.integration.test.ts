import { generateSQL, generateTriggers } from "@senly/schema/engine";
import type { RowDataPacket } from "mysql2/promise";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as z from "zod";

import { senlySchema } from "@/core/db/schema";
import type { MySQLHarness } from "@/test-support/mysql-harness";
import {
	createMySQLHarness,
	integrationUnavailableReason,
} from "@/test-support/mysql-harness";

const mysqlErrorSchema = z.object({
	code: z.union([z.string(), z.number()]),
});

// STRUCTURAL: inspects arbitrary PromiseSettledResult rejection reasons for a MySQL error code.
const errorCode = (reason: unknown): string => {
	const parsed = mysqlErrorSchema.safeParse(reason);
	return parsed.success ? String(parsed.data.code) : String(reason);
};

interface RefundRowFields {
	id?: string;
	payment_intent_id?: string;
	customer_id?: string;
	amount?: number;
	currency?: string;
	provider?: string;
	status?: string;
	failed_at?: Date;
	succeeded_at?: Date;
	idempotency_key?: string | null;
	description?: string;
}

interface LedgerRowFields {
	id?: string;
	entry_group_id?: string;
	direction?: string;
	amount?: number;
	currency?: string;
	account?: string;
	provider?: string;
	source_type?: string;
	source_id?: string;
}

describe.skipIf(integrationUnavailableReason() !== null)(
	"MySQL enforces the billing schema's partial unique keys and guards",
	() => {
		let mysql: MySQLHarness;

		beforeAll(async () => {
			mysql = await createMySQLHarness();
			await mysql.apply(
				generateSQL({ dialect: "mysql", schema: senlySchema }).sql,
			);
			await mysql.apply(
				generateTriggers({ dialect: "mysql", schema: senlySchema }).sql,
			);
		}, 240_000);

		afterAll(async () => {
			await mysql?.teardown();
		}, 60_000);

		const insertRefund = async (fields: RefundRowFields): Promise<void> => {
			const connection = await mysql.pool.getConnection();
			try {
				await connection.query("set foreign_key_checks = 0");
				const row = {
					id: uuidv7(),
					payment_intent_id: uuidv7(),
					customer_id: uuidv7(),
					amount: 100,
					currency: "KES",
					provider: "DARAJA",
					...fields,
				};
				await connection.query("insert into `refunds` set ?", [row]);
			} finally {
				connection.release();
			}
		};

		const insertLeg = async (fields: LedgerRowFields) => {
			const connection = await mysql.pool.getConnection();
			try {
				await connection.query("set foreign_key_checks = 0");
				await connection.query("insert into `ledger_entries` set ?", [
					{
						id: uuidv7(),
						entry_group_id: uuidv7(),
						direction: "DEBIT",
						amount: 100,
						currency: "KES",
						...fields,
					},
				]);
			} finally {
				connection.release();
			}
		};

		it("20 racing in-flight refunds for one payment leave exactly one", async () => {
			const paymentIntentId = uuidv7();
			const results = await Promise.allSettled(
				Array.from({ length: 20 }, () =>
					insertRefund({
						payment_intent_id: paymentIntentId,
						status: "PENDING",
					}),
				),
			);
			expect(
				results.filter((result) => result.status === "fulfilled"),
			).toHaveLength(1);
			expect(
				new Set(
					results.flatMap((result) =>
						result.status === "rejected" ? [errorCode(result.reason)] : [],
					),
				),
			).toEqual(new Set(["ER_DUP_ENTRY"]));
			await expect(
				insertRefund({
					payment_intent_id: paymentIntentId,
					status: "FAILED",
					failed_at: new Date(),
				}),
			).resolves.toBeUndefined();
		});

		it("refund idempotency keys are unique, case-sensitive and may repeat as NULL", async () => {
			await insertRefund({ idempotency_key: null });
			await insertRefund({ idempotency_key: null });
			await insertRefund({ idempotency_key: "Key-ABC" });
			await insertRefund({ idempotency_key: "key-abc" });
			await expect(
				insertRefund({ idempotency_key: "Key-ABC" }),
			).rejects.toMatchObject({
				code: "ER_DUP_ENTRY",
			});
		});

		it("one PROVIDER_CLEARING leg per source, any number of other legs", async () => {
			const sourceId = `pi_${uuidv7()}`;
			const clearing = {
				account: "PROVIDER_CLEARING",
				provider: "DARAJA",
				source_type: "payment_intent",
				source_id: sourceId,
			};
			const racing = await Promise.allSettled(
				Array.from({ length: 10 }, () => insertLeg(clearing)),
			);
			expect(
				racing.filter((result) => result.status === "fulfilled"),
			).toHaveLength(1);
			await insertLeg({ ...clearing, account: "REVENUE" });
			await insertLeg({ ...clearing, account: "REVENUE" });
		});

		it("posted ledger legs and succeeded refunds cannot be changed or deleted", async () => {
			const legId = uuidv7();
			await insertLeg({
				id: legId,
				account: "REVENUE",
				source_type: "t",
				source_id: legId,
			});
			await expect(
				mysql.connection.query(
					"update `ledger_entries` set amount = 1 where id = ?",
					[legId],
				),
			).rejects.toMatchObject({ sqlState: "ST001" });
			await expect(
				mysql.connection.query("delete from `ledger_entries` where id = ?", [
					legId,
				]),
			).rejects.toMatchObject({ sqlState: "ST001" });

			const refundId = uuidv7();
			await insertRefund({
				id: refundId,
				status: "SUCCEEDED",
				succeeded_at: new Date(),
			});
			await expect(
				mysql.connection.query("update `refunds` set amount = 1 where id = ?", [
					refundId,
				]),
			).rejects.toMatchObject({ sqlState: "ST001" });
		});

		it("stores a four-byte emoji in text columns", async () => {
			const refundId = uuidv7();
			await insertRefund({ id: refundId, description: "Asante 🙏🏾 sana" });
			const [rows] = await mysql.connection.query<RowDataPacket[]>(
				"select description from `refunds` where id = ?",
				[refundId],
			);
			expect(rows[0]?.description).toBe("Asante 🙏🏾 sana");
		});
	},
);
