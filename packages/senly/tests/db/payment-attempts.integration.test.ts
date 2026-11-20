import { generateSQL, generateTriggers } from "@senly/schema/engine";
import type { RowDataPacket } from "mysql2/promise";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { paymentAttemptRecord } from "@/core/db/adapters/internal/payment-attempts";
import { senlySchema } from "@/core/db/schema";
import type { DbPaymentAttempt } from "@/core/types/db/schema/db";
import type { MySQLHarness } from "@/test-support/mysql-harness";
import {
	createMySQLHarness,
	integrationUnavailableReason as mysqlUnavailableReason,
} from "@/test-support/mysql-harness";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason as pgUnavailableReason,
} from "@/test-support/pg-harness";

const TWO_POW_60 = 2n ** 60n;
const MAX_38_DIGITS = "9".repeat(38);
const FOUR_BYTE_CHAR = "𝔸";

const fullLength = (length: number) => FOUR_BYTE_CHAR.repeat(length);

const attemptRow = (
	paymentIntentId: string,
	fields: Record<string, unknown> = {},
): Record<string, unknown> => ({
	id: uuidv7(),
	payment_intent_id: paymentIntentId,
	provider: "DARAJA",
	network: "mpesa",
	account: "174379",
	flow: "PUSH_PROMPT",
	status: "STARTED",
	amount: 150_000,
	currency: "KES",
	asset_id: "KES",
	asset_symbol: "KES",
	asset_decimals: 2,
	asset_unit: "KES",
	asset_amount: "150000",
	...fields,
});

const fullLengthKeys = () => ({
	provider: fullLength(64),
	network: fullLength(64),
	account: fullLength(128),
	asset_id: fullLength(128),
	provider_reference: fullLength(255),
});

const errorCode = (reason: unknown): string =>
	reason && typeof reason === "object" && "code" in reason
		? String(reason.code)
		: String(reason);

const settledCodes = (results: PromiseSettledResult<unknown>[]) => ({
	fulfilled: results.filter((result) => result.status === "fulfilled").length,
	codes: new Set(
		results.flatMap((result) =>
			result.status === "rejected" ? [errorCode(result.reason)] : [],
		),
	),
});

describe("payment attempt row mapper", () => {
	// SAFETY: attemptRow plus these fields fills every column the mapper reads.
	const row = attemptRow(uuidv7(), {
		asset_offset: "0",
		asset_amount_received: "0",
		receipt_id: null,
		created_at: new Date(),
		updated_at: new Date(),
	}) as DbPaymentAttempt;

	it.each([
		["asset_amount", 150_000],
		["asset_offset", 0],
		["asset_amount_received", 10n],
		["asset_amount", null],
		["asset_amount", "1.5"],
	])("throws when %s arrives as %o", (column, value) => {
		expect(() => paymentAttemptRecord({ ...row, [column]: value })).toThrow(
			`payment_attempts.${column} arrived as`,
		);
	});

	it("reads each decimal(38, 0) string as a bigint", () => {
		const record = paymentAttemptRecord({
			...row,
			asset_amount: MAX_38_DIGITS,
		});
		expect(record.asset_amount).toBe(BigInt(MAX_38_DIGITS));
		expect(record.asset_offset).toBe(0n);
		expect(record.id).toBe(`pat_${row.id}`);
		expect(record.payment_intent_id).toBe(`pi_${row.payment_intent_id}`);
	});
});

describe.skipIf(pgUnavailableReason() !== null)(
	"payment_attempts on PostgreSQL 16",
	() => {
		let db: TestDatabase;

		beforeAll(async () => {
			db = await createTestDatabase();
		}, 240_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		const createIntent = async (): Promise<string> => {
			const customerId = uuidv7();
			const intentId = uuidv7();
			await db.pool.query(
				"insert into customers (id, first_name, email) values ($1, 'Amina', $2)",
				[customerId, `${customerId}@example.com`],
			);
			await db.pool.query(
				"insert into payment_intents (id, customer_id, amount, phone_number) values ($1, $2, 150000, '254708374149')",
				[intentId, customerId],
			);
			return intentId;
		};

		const insert = async (row: Record<string, unknown>): Promise<void> => {
			const columns = Object.keys(row);
			await db.pool.query(
				`insert into payment_attempts (${columns.map((column) => `"${column}"`).join(", ")}) values (${columns.map((_, index) => `$${index + 1}`).join(", ")})`,
				Object.values(row),
			);
		};

		it("refuses a second live attempt on one intent", async () => {
			const intentId = await createIntent();
			const racing = await Promise.allSettled(
				["STARTED", "PENDING", "OUTCOME_UNKNOWN", "STARTED", "PENDING"].map(
					(status) => insert(attemptRow(intentId, { status })),
				),
			);
			expect(settledCodes(racing)).toEqual({
				fulfilled: 1,
				codes: new Set(["23505"]),
			});
			await expect(
				insert(attemptRow(intentId, { status: "FAILED" })),
			).resolves.toBeUndefined();
		});

		it("refuses a second SUCCEEDED attempt on one intent", async () => {
			const intentId = await createIntent();
			const racing = await Promise.allSettled(
				Array.from({ length: 5 }, () =>
					insert(attemptRow(intentId, { status: "SUCCEEDED" })),
				),
			);
			expect(settledCodes(racing)).toEqual({
				fulfilled: 1,
				codes: new Set(["23505"]),
			});
			await expect(
				insert(attemptRow(intentId, { status: "SUCCEEDED_LATE" })),
			).resolves.toBeUndefined();
		});

		it("refuses an asset_unit that differs from currency", async () => {
			const intentId = await createIntent();
			await expect(
				insert(attemptRow(intentId, { asset_unit: "USD", currency: "KES" })),
			).rejects.toMatchObject({
				code: "23514",
				constraint: "payment_attempt_asset_unit_check",
			});
		});

		it("writes and reads back an asset_amount of 2^60 as the same bigint", async () => {
			const intentId = await createIntent();
			const created = await db.internalAdapter.createPaymentAttempt({
				payment_intent_id: `pi_${intentId}`,
				provider: "DARAJA",
				network: "mpesa",
				account: "174379",
				flow: "PAYER_TRANSFER",
				amount: 150_000,
				currency: "KES",
				asset_id: "KES",
				asset_symbol: "KES",
				asset_decimals: 2,
				asset_unit: "KES",
				asset_amount: TWO_POW_60,
				asset_offset: 7n,
				provider_reference: "ws_CO_191120261030001234",
			});
			expect(created.id).toMatch(/^pat_[0-9a-f-]{36}$/);
			expect(created.asset_amount).toBe(TWO_POW_60);

			const read = await db.internalAdapter.findPaymentAttempt(created.id);
			expect(read?.asset_amount).toBe(TWO_POW_60);
			expect(read?.asset_offset).toBe(7n);
			expect(read?.asset_amount_received).toBe(0n);
			expect(read?.status).toBe("STARTED");
			expect(
				(
					await db.internalAdapter.findPaymentAttemptByProviderReference(
						"DARAJA",
						"ws_CO_191120261030001234",
					)
				)?.id,
			).toBe(created.id);
			expect(
				(
					await db.internalAdapter.listPaymentAttemptsForIntent(
						`pi_${intentId}`,
					)
				).map((attempt) => attempt.id),
			).toEqual([created.id]);
		});

		it("round-trips a 38-digit asset_amount literal unchanged", async () => {
			const intentId = await createIntent();
			const row = attemptRow(intentId, {
				asset_amount: MAX_38_DIGITS,
				asset_amount_received: MAX_38_DIGITS,
			});
			await insert(row);
			const { rows } = await db.pool.query<{
				asset_amount: string;
				asset_amount_received: string;
			}>(
				"select asset_amount, asset_amount_received from payment_attempts where id = $1",
				[row.id],
			);
			expect(rows[0]).toEqual({
				asset_amount: MAX_38_DIGITS,
				asset_amount_received: MAX_38_DIGITS,
			});
			const read = await db.internalAdapter.findPaymentAttempt(
				`pat_${String(row.id)}`,
			);
			expect(read?.asset_amount.toString()).toBe(MAX_38_DIGITS);
		});

		it("keeps every key column at its full length and still enforces each unique key", async () => {
			const intentId = await createIntent();
			const keys = fullLengthKeys();
			const row = attemptRow(intentId, { ...keys, status: "SUCCEEDED" });
			await insert(row);
			const { rows } = await db.pool.query(
				"select provider, network, account, asset_id, provider_reference from payment_attempts where id = $1",
				[row.id],
			);
			expect(rows[0]).toEqual(keys);
			await expect(
				insert(attemptRow(await createIntent(), keys)),
			).rejects.toMatchObject({
				code: "23505",
				constraint: "payment_attempt_provider_reference_idx",
			});
		});
	},
);

describe
	.skipIf(mysqlUnavailableReason() !== null)
	.each(["mysql:8.0", "mysql:8.4", "mysql:9.7"])(
	"payment_attempts on %s",
	(image) => {
		let mysql: MySQLHarness;

		beforeAll(async () => {
			mysql = await createMySQLHarness(image);
			await mysql.apply(
				generateSQL({ dialect: "mysql", schema: senlySchema }).sql,
			);
			await mysql.apply(
				generateTriggers({ dialect: "mysql", schema: senlySchema }).sql,
			);
		}, 300_000);

		afterAll(async () => {
			await mysql?.teardown();
		}, 60_000);

		const insert = async (row: Record<string, unknown>): Promise<void> => {
			const connection = await mysql.pool.getConnection();
			try {
				await connection.query("set foreign_key_checks = 0");
				await connection.query("insert into `payment_attempts` set ?", [row]);
			} finally {
				connection.release();
			}
		};

		const select = async (id: unknown) => {
			const [rows] = await mysql.pool.query<RowDataPacket[]>(
				"select * from `payment_attempts` where id = ?",
				[id],
			);
			return rows[0];
		};

		it("refuses a second live attempt on one intent", async () => {
			const intentId = uuidv7();
			const racing = await Promise.allSettled(
				["STARTED", "PENDING", "OUTCOME_UNKNOWN", "STARTED", "PENDING"].map(
					(status) => insert(attemptRow(intentId, { status })),
				),
			);
			expect(settledCodes(racing)).toEqual({
				fulfilled: 1,
				codes: new Set(["ER_DUP_ENTRY"]),
			});
			await expect(
				insert(attemptRow(intentId, { status: "SUPERSEDED" })),
			).resolves.toBeUndefined();
		});

		it("refuses a second SUCCEEDED attempt on one intent", async () => {
			const intentId = uuidv7();
			const racing = await Promise.allSettled(
				Array.from({ length: 5 }, () =>
					insert(attemptRow(intentId, { status: "SUCCEEDED" })),
				),
			);
			expect(settledCodes(racing)).toEqual({
				fulfilled: 1,
				codes: new Set(["ER_DUP_ENTRY"]),
			});
			await expect(
				insert(attemptRow(intentId, { status: "SUCCEEDED_LATE" })),
			).resolves.toBeUndefined();
		});

		it("refuses an asset_unit that differs from currency", async () => {
			await expect(
				insert(attemptRow(uuidv7(), { asset_unit: "USD", currency: "KES" })),
			).rejects.toMatchObject({ code: "ER_CHECK_CONSTRAINT_VIOLATED" });
		});

		it("reads back an asset_amount of 2^60 as the same bigint", async () => {
			const row = attemptRow(uuidv7(), { asset_amount: TWO_POW_60.toString() });
			await insert(row);
			// SAFETY: `select *` returns every payment_attempts column the mapper reads.
			const record = paymentAttemptRecord(
				(await select(row.id)) as DbPaymentAttempt,
			);
			expect(record.asset_amount).toBe(TWO_POW_60);
		});

		it("round-trips a 38-digit asset_amount literal unchanged", async () => {
			const row = attemptRow(uuidv7(), {
				asset_amount: MAX_38_DIGITS,
				asset_offset: MAX_38_DIGITS,
				asset_amount_received: MAX_38_DIGITS,
			});
			await insert(row);
			expect(await select(row.id)).toMatchObject({
				asset_amount: MAX_38_DIGITS,
				asset_offset: MAX_38_DIGITS,
				asset_amount_received: MAX_38_DIGITS,
			});
		});

		it("builds every unique key with each column at full length", async () => {
			const keys = fullLengthKeys();
			const intentId = uuidv7();
			const row = attemptRow(intentId, { ...keys, status: "PENDING" });
			await insert(row);
			await insert(
				attemptRow(uuidv7(), {
					...keys,
					provider_reference: null,
					status: "SUCCEEDED",
				}),
			);
			expect(await select(row.id)).toMatchObject(keys);
			await expect(insert(attemptRow(uuidv7(), keys))).rejects.toMatchObject({
				code: "ER_DUP_ENTRY",
				sqlMessage: expect.stringContaining(
					"payment_attempt_provider_reference_idx",
				),
			});
			await expect(
				insert(attemptRow(intentId, { status: "STARTED" })),
			).rejects.toMatchObject({
				code: "ER_DUP_ENTRY",
				sqlMessage: expect.stringContaining("payment_attempt_live_idx"),
			});
		});
	},
);
