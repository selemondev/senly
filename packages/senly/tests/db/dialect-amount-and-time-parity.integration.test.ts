import { generateSQL, generateTriggers } from "@senly/schema/engine";
import {
	CollectionMethod,
	Currency,
	LedgerAccount,
	LedgerDirection,
	Model,
	Price,
	Product,
	SubscriptionStatus,
	UsageAggregation,
} from "@senly/shared";
import { createPool } from "mysql2/promise";
import type { Pool as MySqlPoolHandle, RowDataPacket } from "mysql2/promise";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { errorResponse } from "@/core/api/error-response";
import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { updateSubscriptionItem } from "@/core/api/routes/subscription-items/index";
import { createUsageRecord } from "@/core/api/routes/usage-records/index";
import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { createMySqlRuntime } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
import { stripPrefix } from "@/core/db/utils";
import { buildRevenueReport } from "@/core/reports/build";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import type { RateLimiters } from "@/core/types/redis";
import { databasePaymentRegistry } from "@/test-support/database-payment-registry";
import type {
	DirectEndpoint,
	DirectEndpointInput,
} from "@/test-support/direct-endpoint";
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

type DialectName = "pg" | "mysql";

interface Backend {
	adapter: DBAdapter<SenlyOptions>;
	internal: InternalAdapter;
	context: PaymentContext;
}

interface SessionRow extends RowDataPacket {
	mode: string;
	zone: string;
}

interface ZoneRow extends RowDataPacket {
	zone: string;
}

interface StoredAtRow extends RowDataPacket {
	stored_at: string;
}

const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

const silent = {
	debug: () => {},
	info: () => {},
	warn: () => {},
	error: () => {},
};

const options = partialFake<SenlyOptions>({ version: "2026-11-26" });

const contextFor = (
	adapter: DBAdapter<SenlyOptions>,
	internal: InternalAdapter,
) =>
	partialFake<PaymentContext & { requestId: string }>({
		options,
		version: "2026-11-26",
		appName: "dialect-parity",
		baseURL: "https://merchant.example.com",
		tunnelURL: "",
		adapter,
		internalAdapter: internal,
		runtimeEvents: { emit: <T>(value: T) => value },
		requestId: "dialect-parity",
		plugins: [],
		pluginEvents: {},
		logger: silent,
	});

const bindMysql = async (pool: MySqlPoolHandle): Promise<Backend> => {
	const runtime = await createMySqlRuntime(pool, {
		portableSchema: senlySchema,
	});
	const adapter = drizzleAdapter(runtime)(options);
	const internal = createInternalAdapter(adapter, {
		paymentRegistry: databasePaymentRegistry(),
	});
	return { adapter, internal, context: contextFor(adapter, internal) };
};

const MYSQL_TIME_ZONE = "America/New_York";
const INT32_MAX = 2_147_483_647;
const INT32_OVERFLOW = INT32_MAX + 1;

describe.skipIf((pgUnavailableReason() ?? mysqlUnavailableReason()) !== null)(
	"PostgreSQL and MySQL refuse out-of-range amounts and keep the same times",
	() => {
		let pg: TestDatabase;
		let mysql: MySQLHarness;
		let nonStrictPool: MySqlPoolHandle;
		let newYorkPool: MySqlPoolHandle;
		let backends: Record<DialectName, Backend>;
		let nonStrict: Backend;
		let newYork: Backend;

		const sessionPool = (statements: string[]): MySqlPoolHandle => {
			const { host, port, user, password, database } = mysql.connection.config;
			const created = createPool({
				host,
				port,
				user,
				password,
				database,
				connectionLimit: 5,
			});
			created.pool.on("connection", (connection) => {
				for (const statement of statements) connection.query(statement);
			});
			return created;
		};

		beforeAll(async () => {
			[pg, mysql] = await Promise.all([
				createTestDatabase(),
				createMySQLHarness(),
			]);
			await mysql.apply(
				generateSQL({ dialect: "mysql", schema: senlySchema }).sql,
			);
			await mysql.apply(
				generateTriggers({ dialect: "mysql", schema: senlySchema }).sql,
			);
			backends = {
				pg: {
					adapter: pg.adapter,
					internal: pg.internalAdapter,
					context: contextFor(pg.adapter, pg.internalAdapter),
				},
				mysql: await bindMysql(mysql.pool),
			};
			nonStrictPool = sessionPool(["set session sql_mode = ''"]);
			nonStrict = await bindMysql(nonStrictPool);
			newYorkPool = sessionPool([
				`set session time_zone = '${MYSQL_TIME_ZONE}'`,
			]);
			newYork = await bindMysql(newYorkPool);
		}, 600_000);

		afterAll(async () => {
			await Promise.allSettled([
				nonStrictPool?.end(),
				newYorkPool?.end(),
				pg?.teardown(),
				mysql?.teardown(),
			]);
		}, 60_000);

		let seq = 0;

		const outcomeOf = async <T>(run: () => Promise<T>) => {
			try {
				const result = await run();
				return {
					status: result instanceof Response ? result.status : 200,
					code: "",
				};
			} catch (error) {
				const response = errorResponse(error, "dialect-parity");
				return { status: response.status, code: response.body.error.code };
			}
		};

		const seedSubscriptionItem = async (
			{ adapter, internal }: Backend,
			usage: boolean,
		) => {
			seq += 1;
			const product = await internal.createProduct(
				productCreateRequestSchema.parse({
					name: `Quantity plan ${seq}`,
					type: Product.SERVICE,
				}),
			);
			const price = await internal.createPrice(
				priceCreateSchema.parse(
					usage
						? {
								product_id: product.id,
								currency: Currency.KES,
								type: Price.RECURRING,
								pricing_model: Model.TIERED,
								usage_aggregation: UsageAggregation.SUM,
								billing_interval: "MONTH",
								billing_interval_count: 1,
							}
						: {
								product_id: product.id,
								unit_amount: 10_000,
								currency: Currency.KES,
								type: Price.RECURRING,
								billing_interval: "MONTH",
								billing_interval_count: 1,
							},
				),
			);
			if (usage) {
				await internal.createPriceTiers(price.id, [
					{ up_to: 10, unit_amount: 100, flat_amount: 0 },
					{ up_to: null, unit_amount: 50, flat_amount: 0 },
				]);
			}
			const customer = await internal.createCustomer({
				email: `quantity-${seq}-${uuidv7()}@example.com`,
				first_name: "Akinyi",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			const subscription = await internal.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
			await adapter.update({
				model: "subscriptions",
				where: [{ field: "id", value: stripPrefix(subscription.id) }],
				update: {
					status: SubscriptionStatus.ACTIVE,
					current_period_start: new Date(Date.now() - 24 * 60 * 60 * 1000),
				},
			});
			const [item] = await internal.findSubscriptionItemsBySubscription(
				subscription.id,
			);
			if (!item) throw new Error(`subscription ${subscription.id} has no item`);
			return item;
		};

		const call = (
			{ context }: Backend,
			endpoint: DirectEndpoint,
			input: DirectEndpointInput,
			method: string,
		) =>
			outcomeOf(() =>
				endpoint({
					...input,
					context,
					request: new Request("https://merchant.example.com", {
						method,
						headers: { "idempotency-key": crypto.randomUUID() },
					}),
					asResponse: true,
				}),
			);

		it.each(["pg", "mysql"] as const)(
			"%s: a usage record quantity of 2,147,483,648 returns 400, never 500",
			async (dialect) => {
				const backend = backends[dialect];
				const item = await seedSubscriptionItem(backend, true);

				// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
				const endpoint = createUsageRecord(rateLimiters) as DirectEndpoint;
				const outcome = await call(
					backend,
					endpoint,
					{
						body: {
							subscription_item_id: item.id,
							quantity: INT32_OVERFLOW,
							idempotency_key: uuidv7(),
						},
					},
					"POST",
				);

				expect(outcome.status, outcome.code).toBe(400);
				expect(
					await backend.adapter.count({
						model: "usage_records",
						where: [
							{ field: "subscription_item_id", value: stripPrefix(item.id) },
						],
					}),
				).toBe(0);
			},
			60_000,
		);

		it.each(["pg", "mysql"] as const)(
			"%s: a seat quantity of 2,147,483,648 returns 400, never 500",
			async (dialect) => {
				const backend = backends[dialect];
				const item = await seedSubscriptionItem(backend, false);

				// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
				const endpoint = updateSubscriptionItem(rateLimiters) as DirectEndpoint;
				const outcome = await call(
					backend,
					endpoint,
					{
						method: "PUT",
						params: { id: item.id },
						body: { quantity: INT32_OVERFLOW },
					},
					"PUT",
				);

				expect(outcome.status, outcome.code).toBe(400);
				const stored = await backend.internal.findSubscriptionItemById(item.id);
				expect(stored?.quantity).toBe(1);
			},
			60_000,
		);

		const overflowingPrice = async ({ internal }: Backend) => {
			seq += 1;
			const product = await internal.createProduct(
				productCreateRequestSchema.parse({
					name: `Amount plan ${seq}`,
					type: Product.SERVICE,
				}),
			);
			const valid = priceCreateSchema.parse({
				product_id: product.id,
				unit_amount: 1_000,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: "MONTH",
				billing_interval_count: 1,
			});
			return {
				valid,
				overflowing: { ...valid, billing_interval_count: INT32_OVERFLOW },
			};
		};

		const storedIntervalCounts = async (
			{ adapter }: Backend,
			productId: string,
		) =>
			(
				await adapter.findMany({
					model: "prices",
					where: [{ field: "product_id", value: stripPrefix(productId) }],
				})
			).map((price) => price.billing_interval_count);

		const strictOrNot: Array<[string, () => Backend]> = [
			["pg", () => backends.pg],
			["mysql with strict mode", () => backends.mysql],
		];

		it.each(strictOrNot)(
			"%s: an out-of-range price interval count is refused and nothing is stored",
			async (_name, backendOf) => {
				const backend = backendOf();
				const { overflowing } = await overflowingPrice(backend);

				await expect(
					backend.internal.createPrice(overflowing),
				).rejects.toBeDefined();
				expect(
					await storedIntervalCounts(backend, overflowing.product_id),
				).toEqual([]);
			},
			60_000,
		);

		const sessionOf = async (pool: MySqlPoolHandle) => {
			const [rows] = await pool.query<SessionRow[]>(
				"select @@session.sql_mode as mode, @@session.time_zone as zone",
			);
			return rows[0];
		};

		it("mysql: a pool Senly does not use keeps the test's empty sql_mode and New York time zone", async () => {
			const unboundNonStrict = sessionPool(["set session sql_mode = ''"]);
			const unboundNewYork = sessionPool([
				`set session time_zone = '${MYSQL_TIME_ZONE}'`,
			]);
			try {
				expect((await sessionOf(unboundNonStrict))?.mode).toBe("");
				expect((await sessionOf(unboundNewYork))?.zone).toBe(MYSQL_TIME_ZONE);
			} finally {
				await Promise.all([unboundNonStrict.end(), unboundNewYork.end()]);
			}
		});

		it("mysql: Senly sets strict mode and UTC on every connection of the non-strict and New York pools", async () => {
			expect((await sessionOf(nonStrictPool))?.mode).toContain(
				"STRICT_ALL_TABLES",
			);
			const connection = await newYorkPool.getConnection();
			try {
				const [rows] = await connection.query<ZoneRow[]>(
					"select @@session.time_zone as zone",
				);
				expect(rows[0]?.zone).toBe("+00:00");
			} finally {
				connection.release();
			}
		});

		it("mysql: a pool with resetOnRelease is refused at startup with a message naming the option", async () => {
			const { host, port, user, password, database } = mysql.connection.config;
			const resetting = createPool({
				host,
				port,
				user,
				password,
				database,
				connectionLimit: 2,
				resetOnRelease: true,
			});
			try {
				await expect(
					createMySqlRuntime(resetting, {
						portableSchema: senlySchema,
					}),
				).rejects.toThrow(/resetOnRelease/);
			} finally {
				await resetting.end();
			}
		});

		it("mysql: a connection checked out before startup and handed straight to waiting callers runs their queries with strict mode and UTC", async () => {
			const { host, port, user, password, database } = mysql.connection.config;
			const single = createPool({
				host,
				port,
				user,
				password,
				database,
				connectionLimit: 1,
			});
			single.pool.on("connection", (connection) => {
				connection.query("set session sql_mode = ''");
				connection.query(`set session time_zone = '${MYSQL_TIME_ZONE}'`);
			});
			try {
				const held = await single.getConnection();
				const queued = Promise.withResolvers<void>();
				let waiters = 0;
				single.pool.on("enqueue", () => {
					waiters += 1;
					if (waiters === 3) queued.resolve();
				});
				const startup = createMySqlRuntime(single, {
					portableSchema: senlySchema,
				});
				const callers = [sessionOf(single), sessionOf(single)];
				await queued.promise;
				held.release();

				await startup;
				for (const session of await Promise.all(callers)) {
					expect(session?.mode).toContain("STRICT_ALL_TABLES");
					expect(session?.zone).toBe("+00:00");
				}
			} finally {
				await single.end();
			}
		}, 60_000);

		it("mysql without strict mode: an out-of-range price interval count is refused, not cut down to 2,147,483,647", async () => {
			const { overflowing } = await overflowingPrice(nonStrict);

			await expect(
				nonStrict.internal.createPrice(overflowing),
			).rejects.toBeDefined();
			expect(
				await storedIntervalCounts(nonStrict, overflowing.product_id),
			).not.toContain(INT32_MAX);
		}, 60_000);

		it("mysql without strict mode: raising a price interval count out of range is refused, not cut down to 2,147,483,647", async () => {
			const { valid } = await overflowingPrice(nonStrict);
			const price = await nonStrict.internal.createPrice(valid);

			await expect(
				nonStrict.adapter.update({
					model: "prices",
					where: [{ field: "id", value: stripPrefix(price.id) }],
					update: { billing_interval_count: INT32_OVERFLOW },
				}),
			).rejects.toBeDefined();

			const stored = await nonStrict.adapter.findOne({
				model: "prices",
				where: [{ field: "id", value: stripPrefix(price.id) }],
			});
			expect(stored?.billing_interval_count).toBe(1);
		}, 60_000);

		const INSTANTS = [
			"2030-03-10T06:59:59.999Z",
			"2030-03-10T07:00:00.000Z",
			"2030-03-10T20:59:59.999Z",
			"2030-03-10T21:00:00.000Z",
			"2030-11-03T05:59:59.999Z",
			"2030-11-03T06:00:00.000Z",
		];

		const readTimes = async (backend: Backend, instant: string) => {
			const { adapter, internal } = backend;
			const at = new Date(instant);
			seq += 1;
			const customer = await internal.createCustomer({
				email: `times-${seq}-${uuidv7()}@example.com`,
				first_name: "Wanjiru",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			const invoice = await internal.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			await adapter.update({
				model: "invoices",
				where: [{ field: "id", value: stripPrefix(invoice.id) }],
				update: {
					created_at: at,
					period_start: at,
					period_end: new Date(at.getTime() + 30 * 24 * 60 * 60 * 1000),
					due_date: new Date(at.getTime() + 7 * 24 * 60 * 60 * 1000),
				},
			});
			const storedInvoice = await adapter.findOne({
				model: "invoices",
				where: [{ field: "id", value: stripPrefix(invoice.id) }],
			});

			const intent = await internal.createPaymentIntent({
				amount: 1_500,
				currency: Currency.KES,
				phone_number: customer.phone_number ?? "+254700000000",
				customer_id: customer.id,
				provider: "DARAJA",
			});
			const refund = await adapter.create({
				model: "refunds",
				data: {
					currency: "KES",
					payment_intent_id: stripPrefix(intent.id),
					customer_id: stripPrefix(customer.id),
					amount: 1_500,
					provider: "DARAJA",
					created_at: at,
					updated_at: at,
				},
			});

			const group = uuidv7();
			const ledger = await adapter.create({
				model: "ledger_entries",
				data: {
					currency: "KES",
					entry_group_id: group,
					account: LedgerAccount.PROVIDER_CLEARING,
					provider: "DARAJA",
					direction: LedgerDirection.DEBIT,
					amount: 1_500,
					source_type: "time-parity",
					source_id: group,
					created_at: at,
				},
			});

			const iso = (value: Date | null | undefined) =>
				value ? value.toISOString() : null;
			return {
				invoiceCreatedAt: iso(storedInvoice?.created_at),
				invoicePeriodStart: iso(storedInvoice?.period_start),
				invoicePeriodEnd: iso(storedInvoice?.period_end),
				invoiceDueDate: iso(storedInvoice?.due_date),
				refundCreatedAt: iso(refund.created_at),
				ledgerCreatedAt: iso(ledger.created_at),
			};
		};

		it.each(INSTANTS)(
			"invoice, refund and ledger times at %s read back the same on PostgreSQL and on MySQL set to America/New_York",
			async (instant) => {
				const [[zone]] = await newYorkPool.query<ZoneRow[]>(
					"select @@session.time_zone as zone",
				);
				expect(zone?.zone).toBe("+00:00");

				const onPg = await readTimes(backends.pg, instant);
				const onMysql = await readTimes(newYork, instant);

				const at = new Date(instant);
				const plusDays = (days: number) =>
					new Date(at.getTime() + days * 24 * 60 * 60 * 1000).toISOString();
				expect(onPg).toEqual({
					invoiceCreatedAt: instant,
					invoicePeriodStart: instant,
					invoicePeriodEnd: plusDays(30),
					invoiceDueDate: plusDays(7),
					refundCreatedAt: instant,
					ledgerCreatedAt: instant,
				});
				expect(onMysql).toEqual(onPg);
			},
			60_000,
		);

		it("mysql: ledger and refund times are stored as UTC under a New York session", async () => {
			const group = uuidv7();
			await newYork.adapter.create({
				model: "ledger_entries",
				data: {
					currency: "KES",
					entry_group_id: group,
					account: LedgerAccount.PROVIDER_CLEARING,
					provider: "DARAJA",
					direction: LedgerDirection.DEBIT,
					amount: 1_500,
					source_type: "time-storage",
					source_id: group,
					created_at: new Date("2030-03-10T07:00:00.000Z"),
				},
			});

			const [rows] = await mysql.pool.query<StoredAtRow[]>(
				"select cast(created_at as char) as stored_at from ledger_entries where entry_group_id = ?",
				[group],
			);

			expect(rows[0]?.stored_at).toBe("2030-03-10 07:00:00.000000");
		});

		const insertDefaultStamped = async (dialect: DialectName) => {
			const group = uuidv7();
			const before = Date.now();
			if (dialect === "pg") {
				await pg.pool.query(
					`insert into ledger_entries (id, entry_group_id, account, direction, amount, currency, source_type, source_id, provider)
					 values ($1, $2, 'PROVIDER_CLEARING', 'DEBIT', 1500, 'KES', 'default-stamp', $3, 'DARAJA')`,
					[uuidv7(), group, group],
				);
			} else {
				const connection = await newYorkPool.getConnection();
				try {
					await connection.query(
						`insert into ledger_entries (id, entry_group_id, account, direction, amount, currency, source_type, source_id, provider)
						 values (?, ?, 'PROVIDER_CLEARING', 'DEBIT', 1500, 'KES', 'default-stamp', ?, 'DARAJA')`,
						[uuidv7(), group, group],
					);
				} finally {
					connection.release();
				}
			}
			const backend = dialect === "pg" ? backends.pg : newYork;
			const row = await backend.adapter.findOne({
				model: "ledger_entries",
				where: [{ field: "entry_group_id", value: group }],
			});
			return Math.abs(new Date(row!.created_at).getTime() - before);
		};

		it("pg: a ledger row stamped by the column default reads back within a minute of now", async () => {
			expect(await insertDefaultStamped("pg")).toBeLessThan(60_000);
		}, 60_000);

		it("mysql: a ledger row stamped by the column default reads back within a minute of now under a New York session", async () => {
			expect(await insertDefaultStamped("mysql")).toBeLessThan(60_000);
		}, 60_000);

		const PAYMENT_INSTANTS = [
			"2031-03-09T06:59:59.999Z",
			"2031-03-09T07:00:00.000Z",
			"2031-03-09T20:59:59.999Z",
			"2031-03-09T21:00:00.000Z",
			"2031-11-02T05:59:59.999Z",
			"2031-11-02T06:00:00.000Z",
		];

		it("the daily revenue report puts each KES 1,500 payment on the same Nairobi day on PostgreSQL and on MySQL set to America/New_York", async () => {
			for (const backend of [backends.pg, newYork]) {
				for (const [index, instant] of PAYMENT_INSTANTS.entries()) {
					await backend.adapter.create({
						model: "ledger_entries",
						data: {
							currency: "KES",
							entry_group_id: uuidv7(),
							account: LedgerAccount.PROVIDER_CLEARING,
							provider: "DARAJA",
							direction: LedgerDirection.DEBIT,
							amount: 1_500,
							source_type: "revenue-day",
							source_id: `payment-${index}`,
							created_at: new Date(instant),
						},
					});
				}
			}
			const windows = [
				{ start: "2031-03-08T21:00:00Z", end: "2031-03-11T21:00:00Z" },
				{ start: "2031-11-01T21:00:00Z", end: "2031-11-03T21:00:00Z" },
			];

			const reports = [];
			for (const window of windows) {
				const start = Date.parse(window.start) / 1000;
				const end = Date.parse(window.end) / 1000;
				const query = { start, end, interval: "day" as const };
				reports.push({
					onPg: await buildRevenueReport(backends.pg.adapter, query, end),
					onMysql: await buildRevenueReport(newYork.adapter, query, end),
				});
			}

			for (const { onPg, onMysql } of reports) {
				expect(onMysql).toEqual(onPg);
			}
			expect(
				reports[0]!.onPg.data.map((day) => day.payments_collected),
			).toEqual([3 * 1_500, 1_500, 0]);
			expect(
				reports[1]!.onPg.data.map((day) => day.payments_collected),
			).toEqual([2 * 1_500, 0]);
		}, 60_000);
	},
);
