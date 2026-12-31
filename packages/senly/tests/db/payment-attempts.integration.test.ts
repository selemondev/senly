import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { SchemaIR } from "@senly/schema/engine";
import { generateSQL, generateTriggers } from "@senly/schema/engine";
import type { RowDataPacket } from "mysql2/promise";
import { createPool } from "mysql2/promise";
import { types as pgTypes } from "pg";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runWithTransaction } from "@/core/context";
import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { paymentAttemptRecord } from "@/core/db/adapters/internal/payment-attempts";
import type { DatabaseRuntime } from "@/core/db/runtime";
import {
	createMySqlRuntime,
	createPostgresRuntime,
	generateDrizzleSchemaSource,
} from "@/core/db/runtime";
import { toDrizzleIR } from "@/core/db/runtime/drizzle-ir";
import { senlySchema } from "@/core/db/schema";
import { movePaymentAttempt } from "@/core/payments/attempts/status";
import type {
	InternalAdapter,
	PaymentAttemptInsert,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { DbPaymentAttempt } from "@/core/types/db/schema/db";
import type { SenlyOptions } from "@/core/types/init";
import { databasePaymentRegistry } from "@/test-support/database-payment-registry";
import type {
	DatabaseRow,
	MigratedDatabase,
} from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	refusalOf,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import type { MySQLHarness } from "@/test-support/mysql-harness";
import {
	createMySQLHarness,
	integrationUnavailableReason as mysqlUnavailableReason,
} from "@/test-support/mysql-harness";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason as pgUnavailableReason,
} from "@/test-support/pg-harness";

const TWO_POW_60 = 2n ** 60n;
const MAX_38_DIGITS = "9".repeat(38);
const FOUR_BYTE_CHAR = "𝔸";
const PG_NUMERIC_OID = 1700;

const fullLength = (length: number) => FOUR_BYTE_CHAR.repeat(length);

type AttemptRowFields = {
	status?: string;
	asset_unit?: string;
	currency?: string;
	dunning_attempt?: number;
	receipt_id?: string | null;
	asset_offset?: string;
	asset_amount_received?: string;
	created_at?: Date;
	updated_at?: Date;
	provider?: string;
	network?: string;
	account?: string;
	asset_id?: string;
	provider_reference?: string | null;
};

const attemptRow = (
	paymentIntentId: string,
	fields: AttemptRowFields = {},
) => ({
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

const attemptInsert = (
	paymentIntentId: string,
	fields: Partial<PaymentAttemptInsert> = {},
): PaymentAttemptInsert => ({
	payment_intent_id: `pi_${paymentIntentId}`,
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
	asset_amount: 150_000n,
	...fields,
});

const fullLengthKeys = () => ({
	provider: fullLength(64),
	network: fullLength(64),
	account: fullLength(128),
	asset_id: fullLength(128),
	provider_reference: fullLength(255),
});

// STRUCTURAL: extracts the driver error code from any rejected promise reason.
const errorCode = (reason: unknown): string =>
	reason instanceof Object && "code" in reason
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

type Stores = { adapter: DBAdapter; internalAdapter: InternalAdapter };

const storesFor = (runtime: DatabaseRuntime): Stores => {
	const options = partialFake<SenlyOptions>({ version: "2026-11-26" });
	const adapter = drizzleAdapter(runtime)(options);
	return {
		adapter,
		internalAdapter: createInternalAdapter(adapter, {
			paymentRegistry: databasePaymentRegistry(),
		}),
	};
};

const internalAdapterFor = (runtime: DatabaseRuntime): InternalAdapter =>
	storesFor(runtime).internalAdapter;

const expectStaleMoveChangesNoRow = async (
	stores: Stores,
	createIntent: () => Promise<string>,
) => {
	const internal = stores.internalAdapter;
	const stale = await internal.createPaymentAttempt(
		attemptInsert(await createIntent()),
	);
	const sibling = await internal.createPaymentAttempt(
		attemptInsert(await createIntent()),
	);
	const issued = await movePaymentAttempt(
		stores,
		stale,
		{ type: "ISSUE" },
		{
			next_action: { type: "send_transfer" },
		},
	);
	expect(issued.status).toBe("PENDING");

	await expect(
		runWithTransaction(stores.adapter, async () => {
			await movePaymentAttempt(stores, sibling, { type: "ISSUE" });
			await movePaymentAttempt(
				stores,
				stale,
				{ type: "SEND_UNKNOWN" },
				{ last_error: { code: "send_timeout" } },
			);
		}),
	).rejects.toMatchObject({
		errorCode: "INVALID_STATUS_TRANSITION",
		statusCode: 409,
	});

	expect(await internal.findPaymentAttempt(stale.id)).toMatchObject({
		status: "PENDING",
		next_action: { type: "send_transfer" },
		last_error: null,
	});
	expect(await internal.findPaymentAttempt(sibling.id)).toMatchObject({
		status: "STARTED",
		next_action: null,
	});
};

const expectRoundTrips = async (
	internal: InternalAdapter,
	paymentIntentId: string,
	secondIntentId: string,
) => {
	const large = await internal.createPaymentAttempt(
		attemptInsert(paymentIntentId, {
			asset_amount: TWO_POW_60,
			asset_offset: 7n,
			provider_reference: `ws_CO_${paymentIntentId}`,
		}),
	);
	expect(large.id).toMatch(/^pat_[0-9a-f-]{36}$/);
	expect(large.asset_amount).toBe(TWO_POW_60);
	const readLarge = await internal.findPaymentAttempt(large.id);
	expect(readLarge?.asset_amount).toBe(TWO_POW_60);
	expect(readLarge?.asset_offset).toBe(7n);
	expect(readLarge?.asset_amount_received).toBe(0n);
	expect(readLarge?.status).toBe("STARTED");
	expect(
		(
			await internal.findPaymentAttemptByProviderReference(
				"DARAJA",
				`ws_CO_${paymentIntentId}`,
			)
		)?.id,
	).toBe(large.id);
	expect(
		(await internal.listPaymentAttemptsForIntent(`pi_${paymentIntentId}`)).map(
			(attempt) => attempt.id,
		),
	).toEqual([large.id]);

	const widest = await internal.createPaymentAttempt(
		attemptInsert(secondIntentId, {
			asset_amount: BigInt(MAX_38_DIGITS),
			asset_offset: BigInt(MAX_38_DIGITS),
			asset_amount_received: BigInt(MAX_38_DIGITS),
		}),
	);
	const readWidest = await internal.findPaymentAttempt(widest.id);
	expect(readWidest?.asset_amount.toString()).toBe(MAX_38_DIGITS);
	expect(readWidest?.asset_offset.toString()).toBe(MAX_38_DIGITS);
	expect(readWidest?.asset_amount_received.toString()).toBe(MAX_38_DIGITS);
	const emptyIntentId = uuidv7();
	const batched = await internal.listPaymentAttemptsForIntents([
		`pi_${paymentIntentId}`,
		secondIntentId,
		emptyIntentId,
	]);
	expect(
		Object.fromEntries(
			[...batched].map(([id, attempts]) => [
				id,
				attempts.map((attempt) => attempt.id),
			]),
		),
	).toEqual({
		[`pi_${paymentIntentId}`]: [large.id],
		[`pi_${secondIntentId}`]: [widest.id],
		[`pi_${emptyIntentId}`]: [],
	});
	return large.id;
};

describe("payment attempt row mapper", () => {
	const row = partialFake<DbPaymentAttempt>(
		attemptRow(uuidv7(), {
			asset_offset: "0",
			asset_amount_received: "0",
			receipt_id: null,
			created_at: new Date(),
			updated_at: new Date(),
		}),
	);

	it.each([
		["asset_amount", 150_000],
		["asset_offset", 0],
		["asset_amount_received", 10n],
		["asset_amount", null],
		["asset_amount", "1.5"],
	])("throws when %s arrives as %p", (column, value) => {
		expect(() => paymentAttemptRecord({ ...row, [column]: value })).toThrow(
			`payment_attempts.${column} arrived as`,
		);
	});
});

describe.skipIf(pgUnavailableReason() !== null)(
	"payment_attempts on PostgreSQL 16",
	() => {
		let db: TestDatabase;
		let stores: Stores;
		let internal: InternalAdapter;

		beforeAll(async () => {
			db = await createTestDatabase();
			stores = storesFor(
				await createPostgresRuntime(db.pool, { portableSchema: senlySchema }),
			);
			internal = stores.internalAdapter;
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
				"insert into payment_intents (currency, id, customer_id, amount) values ('KES', $1, $2, 150000)",
				[intentId, customerId],
			);
			return intentId;
		};

		const insert = async (row: DatabaseRow): Promise<void> => {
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

		it("refuses a dunning_attempt below 1", async () => {
			const intentId = await createIntent();
			await expect(
				insert(attemptRow(intentId, { dunning_attempt: 0 })),
			).rejects.toMatchObject({
				code: "23514",
				constraint: "payment_attempt_dunning_attempt_check",
			});
			await expect(
				insert(attemptRow(intentId, { dunning_attempt: 1 })),
			).resolves.toBeUndefined();
		});

		it("refuses an attempt whose intent or receipt does not exist", async () => {
			await expect(insert(attemptRow(uuidv7()))).rejects.toMatchObject({
				code: "23503",
				constraint:
					"payment_attempts_payment_intent_id_payment_intents_id_fk_0",
			});
			await expect(
				insert(attemptRow(await createIntent(), { receipt_id: uuidv7() })),
			).rejects.toMatchObject({
				code: "23503",
				constraint: "payment_attempts_receipt_id_payment_receipts_id_fk_1",
			});
		});

		it("writes and reads 2^60 and a 38-digit asset_amount through the runtime adapter unchanged", async () => {
			await expectRoundTrips(
				internal,
				await createIntent(),
				await createIntent(),
			);
		});

		const expectNumericParserRefusal = async (adapter: InternalAdapter) => {
			const created = await adapter.createPaymentAttempt(
				attemptInsert(await createIntent()),
			);
			const original = pgTypes.getTypeParser(PG_NUMERIC_OID, "text");
			pgTypes.setTypeParser(PG_NUMERIC_OID, Number.parseFloat);
			try {
				await expect(
					adapter.findPaymentAttempt(created.id),
				).rejects.toMatchObject({
					code: "DECIMAL_NOT_STRING",
					message: expect.stringContaining(
						"payment_attempts.asset_amount arrived as number",
					),
				});
			} finally {
				pgTypes.setTypeParser(PG_NUMERIC_OID, original);
			}
			expect((await adapter.findPaymentAttempt(created.id))?.asset_amount).toBe(
				150_000n,
			);
		};

		it("refuses to read an asset amount a NUMERIC type parser turned into a number", async () => {
			await expectNumericParserRefusal(internal);
		});

		it("refuses the same read through the generated Drizzle schema source", async () => {
			const source = generateDrizzleSchemaSource(
				"pg",
				toDrizzleIR(senlySchema, { dialect: "postgres" }),
			);
			const directory = mkdtempSync(
				join(fileURLToPath(new URL(".", import.meta.url)), ".generated-"),
			);
			try {
				const file = join(directory, "schema.ts");
				writeFileSync(file, source);
				const schema = await import(file);
				await expectNumericParserRefusal(
					internalAdapterFor(await createPostgresRuntime(db.pool, { schema })),
				);
			} finally {
				rmSync(directory, { recursive: true, force: true });
			}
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

		it("changes no row when an attempt moves from a status it already left", async () => {
			await expectStaleMoveChangesNoRow(stores, createIntent);
		});
	},
);

describe
	.skipIf(mysqlUnavailableReason() !== null)
	.each(["mysql:8.0", "mysql:8.4", "mysql:9.7"])(
	"payment_attempts on %s",
	(image) => {
		let mysql: MySQLHarness;
		let stores: Stores;
		let internal: InternalAdapter;

		beforeAll(async () => {
			mysql = await createMySQLHarness(image);
			await mysql.apply(
				generateSQL({ dialect: "mysql", schema: senlySchema }).sql,
			);
			await mysql.apply(
				generateTriggers({ dialect: "mysql", schema: senlySchema }).sql,
			);
			stores = storesFor(
				await createMySqlRuntime(mysql.pool, {
					portableSchema: senlySchema,
				}),
			);
			internal = stores.internalAdapter;
		}, 300_000);

		afterAll(async () => {
			await mysql?.teardown();
		}, 60_000);

		const createIntent = async (): Promise<string> => {
			const customerId = uuidv7();
			const intentId = uuidv7();
			await mysql.pool.query(
				"insert into `customers` (id, first_name, email) values (?, 'Amina', ?)",
				[customerId, `${customerId}@example.com`],
			);
			await mysql.pool.query(
				"insert into `payment_intents` (currency, id, customer_id, amount) values ('KES', ?, ?, 150000)",
				[intentId, customerId],
			);
			return intentId;
		};

		const insert = async (
			row: DatabaseRow,
			{ foreignKeys }: { foreignKeys: boolean } = { foreignKeys: false },
		): Promise<void> => {
			const connection = await mysql.pool.getConnection();
			try {
				await connection.query(
					`set foreign_key_checks = ${foreignKeys ? 1 : 0}`,
				);
				await connection.query("insert into `payment_attempts` set ?", [row]);
			} finally {
				await connection.query("set foreign_key_checks = 1");
				connection.release();
			}
		};

		const select = async (id: string) => {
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
			).rejects.toMatchObject({
				code: "ER_CHECK_CONSTRAINT_VIOLATED",
				sqlMessage: expect.stringContaining("payment_attempt_asset_unit_check"),
			});
		});

		it("refuses a dunning_attempt below 1", async () => {
			await expect(
				insert(attemptRow(uuidv7(), { dunning_attempt: 0 })),
			).rejects.toMatchObject({
				code: "ER_CHECK_CONSTRAINT_VIOLATED",
				sqlMessage: expect.stringContaining(
					"payment_attempt_dunning_attempt_check",
				),
			});
		});

		it("refuses an attempt whose intent or receipt does not exist", async () => {
			await expect(
				insert(attemptRow(uuidv7()), { foreignKeys: true }),
			).rejects.toMatchObject({
				code: "ER_NO_REFERENCED_ROW_2",
				sqlMessage: expect.stringContaining(
					"payment_attempts_payment_intent_id_payment_intents_id_fk_0",
				),
			});
			await expect(
				insert(attemptRow(await createIntent(), { receipt_id: uuidv7() }), {
					foreignKeys: true,
				}),
			).rejects.toMatchObject({
				code: "ER_NO_REFERENCED_ROW_2",
				sqlMessage: expect.stringContaining(
					"payment_attempts_receipt_id_payment_receipts_id_fk_1",
				),
			});
		});

		it("writes and reads 2^60 and a 38-digit asset_amount through the runtime adapter unchanged", async () => {
			const id = await expectRoundTrips(
				internal,
				await createIntent(),
				await createIntent(),
			);
			expect(await select(id.slice("pat_".length))).toMatchObject({
				asset_amount: TWO_POW_60.toString(),
			});
		});

		it("refuses to read an asset amount the mysql2 decimalNumbers option turned into a number", async () => {
			const created = await internal.createPaymentAttempt(
				attemptInsert(await createIntent()),
			);
			const numberPool = createPool({
				...mysql.connectionOptions,
				decimalNumbers: true,
			});
			try {
				const numbers = internalAdapterFor(
					await createMySqlRuntime(numberPool, {
						portableSchema: senlySchema,
					}),
				);
				await expect(
					numbers.findPaymentAttempt(created.id),
				).rejects.toMatchObject({
					code: "DECIMAL_NOT_STRING",
					message: expect.stringContaining(
						"payment_attempts.asset_amount arrived as number",
					),
				});
			} finally {
				await numberPool.end();
			}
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

		it("changes no row when an attempt moves from a status it already left", async () => {
			await expectStaleMoveChangesNoRow(stores, createIntent);
		});
	},
);

const FORMAT_CHECKS = [
	"payment_attempt_currency_format_check",
	"payment_attempt_asset_unit_format_check",
];

const schemaWithoutFormatChecks = (): SchemaIR => ({
	...senlySchema,
	tables: senlySchema.tables.map((table) => {
		if (table.name !== "payment_attempts") return table;
		const stripped = {
			...table,
			checks: table.checks.filter(
				(check) => !FORMAT_CHECKS.includes(check.name),
			),
		};
		if (table.ownership) {
			stripped.ownership = {
				...table.ownership,
				checks: Object.fromEntries(
					Object.entries(table.ownership.checks).filter(
						([name]) => !FORMAT_CHECKS.includes(name),
					),
				),
			};
		}
		return stripped;
	}),
});

describe.skipIf(mysqlUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"payment_attempts currency format on %s",
	(engine) => {
		let db: MigratedDatabase;
		let upgradeSql: string[];

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithoutFormatChecks());
			const upgrade = await db.plan();
			upgradeSql = upgrade.statements
				.filter((entry) => entry.kind !== "registry")
				.map((entry) => entry.sql);
			await db.apply(upgrade);
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		const insertWithCurrency = async (currency: string) => {
			const customerId = uuidv7();
			const intentId = uuidv7();
			await db.insert("customers", {
				id: customerId,
				first_name: "Amina",
				email: `${customerId}@example.com`,
			});
			await db.insert("payment_intents", {
				currency: "KES",
				id: intentId,
				customer_id: customerId,
				amount: 150_000,
			});
			await db.insert(
				"payment_attempts",
				attemptRow(intentId, { currency, asset_unit: currency }),
			);
		};

		const postgres = engine === "postgres:16";

		it("adds both checks to an existing database, and a second migrate run plans nothing", async () => {
			expect(upgradeSql).toEqual(
				postgres
					? [
							'alter table "payment_attempts" add constraint "payment_attempt_currency_format_check" check ("currency" ~ \'^[A-Z]{3}$\');',
							'alter table "payment_attempts" add constraint "payment_attempt_asset_unit_format_check" check ("asset_unit" ~ \'^[A-Z]{3}$\');',
						]
					: [
							"alter table `payment_attempts` add constraint `payment_attempt_currency_format_check` check (regexp_like(`currency`, '^[A-Z]{3}(?!(?s:.))', 'c'));",
							"alter table `payment_attempts` add constraint `payment_attempt_asset_unit_format_check` check (regexp_like(`asset_unit`, '^[A-Z]{3}(?!(?s:.))', 'c'));",
						],
			);
			const second = await db.plan();
			expect(second.refusals).toEqual([]);
			expect(second.statements.map((entry) => entry.sql)).toEqual([]);
		});

		it.each(["KES", "USD"])("accepts %s", async (currency) => {
			await expect(insertWithCurrency(currency)).resolves.toBeUndefined();
		});

		it.each(["kes", "", "KE", "K3S", "kES", "ÉUR"])(
			"refuses %j in currency and asset_unit",
			async (currency) => {
				expect(await refusalOf(insertWithCurrency(currency))).toEqual({
					kind: "check",
					text: postgres
						? "payment_attempt_asset_unit_format_check"
						: "Check constraint 'payment_attempt_asset_unit_format_check' is violated.",
				});
			},
		);

		it("refuses a four-letter code", async () => {
			expect(await refusalOf(insertWithCurrency("KESX"))).toEqual({
				kind: "other",
				text: postgres
					? "value too long for type character varying(3)"
					: "Data too long for column 'currency' at row 1",
			});
		});
	},
);
