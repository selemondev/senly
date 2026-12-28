import { randomUUID } from "node:crypto";

import { ApiError } from "@senly/errors";
import { generateSQL, generateTriggers } from "@senly/schema/engine";
import {
	CollectionMethod,
	Currency,
	EventsEnum,
	InvoiceStatus,
	Model,
	Price,
	Product,
	ProviderCallbackOutcome,
	SubscriptionStatus,
	UsageAggregation,
	WebHookStatus,
	WebhookEndpointDisabledReason,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
	applyBalanceToInvoice,
	creditBalance,
	debitBalance,
} from "@/core/customer-balance";
import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import type { ModelMap, ModelName } from "@/core/db/hooks";
import type { DatabaseRuntime } from "@/core/db/runtime";
import { createMySqlRuntime, createPostgresRuntime } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { bucketStartOf } from "@/core/metering/rollups";
import {
	planDunningAction,
	nextReminderCheckAt,
} from "@/core/payments/dunning-cadence";
import { resolveRetentionOptions, runRetentionPurge } from "@/core/retention";
import {
	meterCreateSchema,
	priceCreateSchema,
	productCreateRequestSchema,
	usageEventCreateSchema,
	webhookEndpointCreateRequestSchema,
} from "@/core/schemas";
import { resolveDunningConfig } from "@/core/subscriptions/retry-policy";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	disableWebhookEndpoint,
	isWebhookEndpointDueForDisable,
	resolveWebhookAutoDisable,
} from "@/core/webhooks/endpoint-health";
import { databasePaymentRegistry } from "@/test-support/database-payment-registry";
import { withEndpointSecret } from "@/test-support/endpoint-secret";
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

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

const DIALECTS = ["postgres", "mysql"] as const;
type Dialect = (typeof DIALECTS)[number];

type QueryCell = string | number | boolean | Date | bigint | null;
type Row = Record<string, QueryCell>;

interface Backend {
	adapter: DBAdapter<SenlyOptions>;
	internal: InternalAdapter;
	context: PaymentContext;
	query: (text: string, params?: unknown[]) => Promise<Row[]>;
}

const silent = partialFake<PaymentContext["logger"]>({
	info: () => {},
	warn: () => {},
	error: () => {},
});

const bind = (runtime: DatabaseRuntime, query: Backend["query"]): Backend => {
	const options = partialFake<SenlyOptions>({ version: DEFAULT_VERSION });
	const adapter = drizzleAdapter(runtime)(options);
	const internal = createInternalAdapter(adapter, {
		paymentRegistry: databasePaymentRegistry(),
	});
	const context = partialFake<PaymentContext>({
		options,
		version: DEFAULT_VERSION,
		appName: "billing-features",
		baseURL: "https://merchant.example.com",
		adapter,
		internalAdapter: internal,
		runtimeEvents: { emit: <T>(value: T) => value },
		plugins: [],
		pluginEvents: {},
		logger: silent,
	});
	return { adapter, internal, context, query };
};

const failureOf = async <T>(operation: () => Promise<T>): Promise<Error> => {
	try {
		await operation();
	} catch (error) {
		if (error instanceof Error) return error;
		throw new Error(`Expected Error rejection, got ${String(error)}`);
	}
	throw new Error("Expected the call to fail");
};

describe.skipIf((pgUnavailableReason() ?? mysqlUnavailableReason()) !== null)(
	"billing features behave the same on PostgreSQL and MySQL",
	() => {
		let pg: TestDatabase;
		let mysql: MySQLHarness;
		// SAFETY: beforeAll assigns both postgres and mysql before any test executes.
		const backends = {} as Record<Dialect, Backend>;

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
			backends.postgres = bind(
				await createPostgresRuntime(pg.pool, { portableSchema: senlySchema }),
				async (text, params = []) => (await pg.pool.query(text, params)).rows,
			);
			backends.mysql = bind(
				await createMySqlRuntime(mysql.pool, {
					portableSchema: senlySchema,
				}),
				async (text, params = []) => {
					const [rows] = await mysql.pool.query(
						text.replace(/\$\d+/g, "?"),
						params,
					);
					// SAFETY: SELECT statements on mysql2 return row arrays matching Row[].
					return rows as Row[];
				},
			);
		}, 240_000);

		afterAll(async () => {
			await Promise.allSettled([pg?.teardown(), mysql?.teardown()]);
		}, 60_000);

		let seq = 0;
		const next = () => {
			seq += 1;
			return `${seq}_${randomUUID().slice(0, 8)}`;
		};

		const seedCustomer = (backend: Backend) => {
			const key = next();
			return backend.internal.createCustomer({
				email: `billing-${key}@example.com`,
				first_name: "Wanjiru",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
				external_id: `user_${key}`,
			});
		};

		const patch = <M extends ModelName>(
			backend: Backend,
			model: M,
			id: string,
			update: ModelMap[M]["update"],
		) =>
			backend.adapter.update({
				model,
				where: [{ field: "id", value: stripPrefix(id) }],
				update,
			});

		const seedInvoice = async (
			backend: Backend,
			customerId: string,
			total: number,
		) => {
			const invoice = await backend.internal.createInvoice({
				currency: "KES",
				customer_id: customerId,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			await patch(backend, "invoices", invoice.id, {
				subtotal: total,
				total,
				amount_due: total,
			});
			return invoice;
		};

		const invoiceRow = async (backend: Backend, invoiceId: string) => {
			const [row] = await backend.query(
				"select status, total, amount_paid, amount_due, balance_applied from invoices where id = $1",
				[stripPrefix(invoiceId)],
			);
			return {
				status: row!.status,
				total: Number(row!.total),
				amount_paid: Number(row!.amount_paid),
				amount_due: Number(row!.amount_due),
				balance_applied: Number(row!.balance_applied),
			};
		};

		const customerBalance = async (backend: Backend, customerId: string) => {
			const [row] = await backend.query(
				"select balance from customer_balances where customer_id = $1 and currency = 'KES'",
				[stripPrefix(customerId)],
			);
			return Number(row?.balance ?? 0);
		};

		const writer = { apiVersion: DEFAULT_VERSION };

		it.each(DIALECTS)(
			"%s: customer balance credits, debits and invoice application keep one running balance",
			async (dialect) => {
				const backend = backends[dialect];
				const { adapter, internal } = backend;
				const customer = await seedCustomer(backend);
				const customerId = stripPrefix(customer.id);

				const invoiceA = await seedInvoice(backend, customer.id, 3_000);
				const invoiceC = await seedInvoice(backend, customer.id, 2_500);
				const finalizedA = await internal.finalizeInvoice(invoiceA.id);
				expect(finalizedA).toMatchObject({
					status: InvoiceStatus.OPEN,
					amount_due: 3_000,
				});
				expect(await customerBalance(backend, customerId)).toBe(0);

				const credit = await creditBalance(
					internal,
					adapter,
					{
						currency: "KES",
						customerId,
						type: "ADJUSTMENT",
						amount: 5_000,
						description: "Goodwill credit",
						idempotencyKey: "credit-once",
					},
					writer,
				);
				expect(credit.created).toBe(true);
				expect(credit.transaction).toMatchObject({
					amount: 5_000,
					ending_balance: 5_000,
					type: "ADJUSTMENT",
				});
				const replay = await creditBalance(
					internal,
					adapter,
					{
						currency: "KES",
						customerId,
						type: "ADJUSTMENT",
						amount: 5_000,
						idempotencyKey: "credit-once",
					},
					writer,
				);
				expect(replay.created).toBe(false);
				expect(replay.transaction.id).toBe(credit.transaction.id);

				const debit = await debitBalance(
					internal,
					adapter,
					{ currency: "KES", customerId, type: "ADJUSTMENT", amount: 1_000 },
					writer,
				);
				expect(debit.transaction).toMatchObject({
					amount: -1_000,
					ending_balance: 4_000,
				});
				const overdraw = await failureOf(() =>
					debitBalance(
						internal,
						adapter,
						{
							currency: "KES",
							customerId,
							type: "ADJUSTMENT",
							amount: 9_999_999,
						},
						writer,
					),
				);
				expect(overdraw).toBeInstanceOf(ApiError);
				expect(overdraw).toMatchObject({
					errorCode: "CUSTOMER_BALANCE_INSUFFICIENT",
					statusCode: 409,
				});
				expect(await customerBalance(backend, customerId)).toBe(4_000);

				const applied = await applyBalanceToInvoice(
					internal,
					adapter,
					{ invoiceId: stripPrefix(invoiceA.id), onPaymentInProgress: "throw" },
					writer,
				);
				expect(applied.applied).toBe(3_000);
				expect(applied.transaction).toMatchObject({
					amount: -3_000,
					ending_balance: 1_000,
					type: "INVOICE_APPLIED",
				});
				expect(await invoiceRow(backend, invoiceA.id)).toEqual({
					status: InvoiceStatus.PAID,
					total: 3_000,
					amount_paid: 3_000,
					amount_due: 0,
					balance_applied: 3_000,
				});

				const finalizedC = await internal.finalizeInvoice(invoiceC.id);
				expect(finalizedC).toMatchObject({
					status: InvoiceStatus.OPEN,
					amount_due: 1_500,
				});
				expect(await invoiceRow(backend, invoiceC.id)).toEqual({
					status: InvoiceStatus.OPEN,
					total: 2_500,
					amount_paid: 1_000,
					amount_due: 1_500,
					balance_applied: 1_000,
				});
				expect(await customerBalance(backend, customerId)).toBe(0);

				const transactions = (
					await backend.query(
						"select id, type, amount, ending_balance, invoice_id from customer_balance_transactions where customer_id = $1",
						[customerId],
					)
				)
					.map((row) => ({
						id: String(row.id),
						type: String(row.type),
						amount: Number(row.amount),
						ending_balance: Number(row.ending_balance),
						invoice_id: row.invoice_id === null ? null : String(row.invoice_id),
					}))
					.sort((left, right) => right.ending_balance - left.ending_balance);
				expect(
					transactions.map(({ type, amount, ending_balance, invoice_id }) => ({
						type,
						amount,
						ending_balance,
						invoice_id,
					})),
				).toEqual([
					{
						type: "ADJUSTMENT",
						amount: 5_000,
						ending_balance: 5_000,
						invoice_id: null,
					},
					{
						type: "ADJUSTMENT",
						amount: -1_000,
						ending_balance: 4_000,
						invoice_id: null,
					},
					{
						type: "INVOICE_APPLIED",
						amount: -3_000,
						ending_balance: 1_000,
						invoice_id: stripPrefix(invoiceA.id),
					},
					{
						type: "INVOICE_APPLIED",
						amount: -1_000,
						ending_balance: 0,
						invoice_id: stripPrefix(invoiceC.id),
					},
				]);
				expect(transactions[0]!.id).toBe(stripPrefix(credit.transaction.id));

				const sourceIds = new Set(transactions.map((row) => row.id));
				const legs = (
					await backend.query(
						"select source_id, direction, amount from ledger_entries where account = 'CUSTOMER_BALANCE'",
					)
				).filter((row) => sourceIds.has(String(row.source_id)));
				const total = (direction: string) =>
					legs
						.filter((row) => row.direction === direction)
						.reduce((sum, row) => sum + Number(row.amount), 0);
				expect({ credit: total("CREDIT"), debit: total("DEBIT") }).toEqual({
					credit: 5_000,
					debit: 5_000,
				});
				expect(await checkLedgerConservation(adapter)).toEqual([]);
			},
			120_000,
		);

		it.each(DIALECTS)(
			"%s: metered usage rolls up, burns credits and bills lines carrying meter_id",
			async (dialect) => {
				const backend = backends[dialect];
				const { adapter, internal } = backend;
				const customer = await seedCustomer(backend);
				const customerId = stripPrefix(customer.id);
				const key = next();
				const eventName = `api.calls.${key}`;

				const product = await internal.createProduct(
					productCreateRequestSchema.parse({
						name: `Metered plan ${key}`,
						type: Product.SERVICE,
					}),
				);
				const meter = await internal.createMeter(
					meterCreateSchema.parse({
						name: `Calls ${key}`,
						slug: `calls_${key}`,
						event_name: eventName,
						aggregation: UsageAggregation.SUM,
						aggregation_property: "quantity",
						active: true,
					}),
				);
				const price = await internal.createPrice(
					priceCreateSchema.parse({
						product_id: product.id,
						meter_id: meter.id,
						unit_amount: 100,
						currency: Currency.KES,
						type: Price.METERED,
						pricing_model: Model.PER_UNIT,
						usage_aggregation: UsageAggregation.SUM,
						billing_interval: "MONTH",
						billing_interval_count: 1,
					}),
				);
				expect(price.meter_id).toBe(meter.id);

				const subscription = await internal.createSubscription({
					customer_id: customer.id,
					items: [{ price_id: price.id, quantity: 1 }],
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
					cancel_at_period_end: false,
				});
				const periodStart = bucketStartOf(new Date(Date.now() - 30 * DAY_MS));
				const periodEnd = new Date(Date.now() - 60_000);
				await patch(backend, "subscriptions", subscription.id, {
					current_period_start: periodStart,
					current_period_end: periodEnd,
					billing_cycle_anchor: periodStart,
				});

				const record = (quantity: number, at: Date, idempotencyKey: string) =>
					internal.createUsageEvent({
						...usageEventCreateSchema.parse({
							external_customer_id: customer.external_id,
							event_name: eventName,
							properties: { quantity },
							idempotency_key: idempotencyKey,
						}),
						timestamp: at,
					});
				const firstEvent = await record(
					10,
					new Date(periodStart.getTime() + 5 * DAY_MS),
					`${key}-a`,
				);
				await record(
					7,
					new Date(periodStart.getTime() + 5 * DAY_MS + 10 * 60_000),
					`${key}-b`,
				);
				await record(
					3,
					new Date(periodStart.getTime() + 9 * DAY_MS),
					`${key}-c`,
				);
				const replayed = await record(
					10,
					new Date(periodStart.getTime() + 5 * DAY_MS),
					`${key}-a`,
				);
				expect(replayed.id).toBe(firstEvent.id);

				const usage = () =>
					internal.getMeterUsage(meter.id, customerId, periodStart, periodEnd);
				expect(await usage()).toMatchObject({
					meter_id: meter.id,
					measured_usage: 20,
					available_credits: 0,
					credited_usage: 0,
					billable_usage: 20,
				});

				const rollupRows = async () =>
					(
						await backend.query(
							"select event_count, value_sum from meter_usage_rollups where meter_id = $1 and customer_id = $2",
							[stripPrefix(meter.id), customerId],
						)
					)
						.map((row) => ({
							event_count: Number(row.event_count),
							value_sum: Number(row.value_sum),
						}))
						.sort((left, right) => left.value_sum - right.value_sum);

				await adapter.deleteMany({
					model: "meter_usage_rollups",
					where: [{ field: "meter_id", value: stripPrefix(meter.id) }],
				});
				expect(await rollupRows()).toEqual([]);

				const rebuild = await internal.rebuildMeterUsageRollups(
					stripPrefix(meter.id),
					undefined,
					true,
				);
				expect(rebuild).toEqual({
					customers: 1,
					buckets: expect.any(Number),
					completed: true,
				});
				const rebuilt = await rollupRows();
				expect(rebuilt.reduce((sum, row) => sum + row.value_sum, 0)).toBe(20);
				expect(rebuilt.reduce((sum, row) => sum + row.event_count, 0)).toBe(3);
				expect(rebuilt).toContainEqual({ event_count: 2, value_sum: 17 });
				const [meterRow] = await backend.query(
					"select rollups_ready_at from meters where id = $1",
					[stripPrefix(meter.id)],
				);
				expect(meterRow!.rollups_ready_at).not.toBeNull();
				expect((await usage()).measured_usage).toBe(20);

				await internal.insertCustomerMeterCredit({
					customer_id: customerId,
					meter_id: stripPrefix(meter.id),
					amount: 5,
				});
				expect(await usage()).toMatchObject({
					measured_usage: 20,
					available_credits: 0,
					credited_usage: 5,
					billable_usage: 15,
				});
				const remainders = () =>
					backend.query(
						"select remaining from customer_meter_credit_remainders where customer_id = $1 and meter_id = $2",
						[customerId, stripPrefix(meter.id)],
					);
				expect(
					(await remainders()).map((row) => Number(row.remaining)),
				).toEqual([5]);

				const closed = { start: periodStart, end: periodEnd };
				await patch(backend, "subscriptions", subscription.id, {
					current_period_start: periodEnd,
					current_period_end: new Date(periodEnd.getTime() + 30 * DAY_MS),
				});
				const invoice = await internal.createRenewalInvoice(
					subscription.id,
					closed,
				);
				expect(invoice).toMatchObject({ subtotal: 15 * 100 });

				const lines = await backend.query(
					"select meter_id, price_id, quantity, amount from invoice_line_items where invoice_id = $1 and meter_id is not null",
					[stripPrefix(invoice!.id)],
				);
				expect(
					lines.map((row) => ({
						meter_id: row.meter_id,
						price_id: row.price_id,
						quantity: Number(row.quantity),
						amount: Number(row.amount),
					})),
				).toEqual([
					{
						meter_id: stripPrefix(meter.id),
						price_id: stripPrefix(price.id),
						quantity: 15,
						amount: 1_500,
					},
				]);
				expect(
					(await remainders()).map((row) => Number(row.remaining)),
				).toEqual([0]);
				const [consumed] = await backend.query(
					"select sum(amount) as consumed from customer_meter_credit_consumptions where customer_id = $1 and meter_id = $2",
					[customerId, stripPrefix(meter.id)],
				);
				expect(Number(consumed!.consumed)).toBe(5);

				const tiered = await internal.createPrice(
					priceCreateSchema.parse({
						product_id: product.id,
						currency: Currency.KES,
						type: Price.RECURRING,
						pricing_model: Model.TIERED,
						usage_aggregation: UsageAggregation.SUM,
						billing_interval: "MONTH",
						billing_interval_count: 1,
					}),
				);
				await internal.createPriceTiers(tiered.id, [
					{ up_to: null, unit_amount: 100, flat_amount: 0 },
				]);
				const reported = await internal.createSubscription({
					customer_id: customer.id,
					items: [{ price_id: tiered.id, quantity: 1 }],
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
					cancel_at_period_end: false,
				});
				const usageRecord = await internal.createUsageRecord({
					subscription_item_id: reported.items[0]!.id,
					quantity: 4,
					idempotency_key: `${key}-record`,
				});
				expect(usageRecord.quantity).toBe(4);
				const [stored] = await backend.query(
					"select price_id, subscription_item_id, quantity from usage_records where id = $1",
					[stripPrefix(usageRecord.id)],
				);
				expect({
					price_id: stored!.price_id,
					subscription_item_id: stored!.subscription_item_id,
					quantity: Number(stored!.quantity),
				}).toEqual({
					price_id: stripPrefix(tiered.id),
					subscription_item_id: stripPrefix(reported.items[0]!.id),
					quantity: 4,
				});
			},
			120_000,
		);

		it.each(DIALECTS)(
			"%s: a failing webhook endpoint is counted, throttled and auto-disabled",
			async (dialect) => {
				const backend = backends[dialect];
				const { adapter, internal, context } = backend;
				const endpoint = await internal.createWebhookEndpoint(
					withEndpointSecret(
						webhookEndpointCreateRequestSchema.parse({
							url: `https://hooks.example.com/${next()}`,
							enabled_events: [EventsEnum.CUSTOMER_BALANCE_TRANSACTION_CREATED],
							api_version: DEFAULT_VERSION,
						}),
					),
				);
				const endpointId = stripPrefix(endpoint.id);
				expect(endpoint).toMatchObject({
					is_active: true,
					disabled_reason: null,
					failing_since: null,
					throttled_until: null,
				});

				const customer = await seedCustomer(backend);
				const customerId = stripPrefix(customer.id);
				const credit = (idempotencyKey: string) =>
					creditBalance(
						internal,
						adapter,
						{
							currency: "KES",
							customerId,
							type: "ADJUSTMENT",
							amount: 100,
							idempotencyKey,
						},
						writer,
					);
				const first = await credit("first");
				const second = await credit("second");
				const [firstDelivery] = await internal.findWebhookDeliveriesByEvent(
					first.event!.id,
				);
				const [secondDelivery] = await internal.findWebhookDeliveriesByEvent(
					second.event!.id,
				);
				expect(firstDelivery).toMatchObject({
					endpoint_id: endpoint.id,
					status: WebHookStatus.PENDING,
					attempts: 0,
					url: endpoint.url,
				});
				expect(firstDelivery!.payload).toMatchObject({
					type: EventsEnum.CUSTOMER_BALANCE_TRANSACTION_CREATED,
				});

				const failed = await internal.updateWebhookDeliveryStatusIfCurrent(
					firstDelivery!.id,
					[WebHookStatus.PENDING],
					{
						status: WebHookStatus.FAILED,
						status_code: 500,
						attempts: 1,
						response_time_ms: 120,
						error: "HTTP 500",
					},
				);
				expect(failed).toMatchObject({
					status: WebHookStatus.FAILED,
					status_code: 500,
					attempts: 1,
					error: "HTTP 500",
				});
				expect(
					await internal.updateWebhookDeliveryStatusIfCurrent(
						firstDelivery!.id,
						[WebHookStatus.PENDING],
						{ status: WebHookStatus.SUCCEEDED },
					),
				).toBeNull();

				const startedFailing = new Date();
				const counts: number[] = [];
				let failingSince: Date | null = null;
				for (let attempt = 0; attempt < 3; attempt++) {
					const failure = await internal.recordWebhookEndpointFailure(
						endpointId,
						new Date(startedFailing.getTime() + attempt * 1_000),
					);
					counts.push(failure!.consecutive_failures);
					failingSince ??= failure!.failing_since;
					expect(failure!.failing_since.getTime()).toBe(failingSince.getTime());
				}
				expect(counts).toEqual([1, 2, 3]);
				expect(failingSince!.getTime()).toBe(startedFailing.getTime());

				const rule = resolveWebhookAutoDisable({
					afterHours: 24,
					minFailures: 3,
				});
				const failure = {
					consecutive_failures: 3,
					failing_since: failingSince!,
				};
				expect(
					isWebhookEndpointDueForDisable(
						rule,
						failure,
						new Date(failingSince!.getTime() + 23 * HOUR_MS),
					),
				).toBe(false);
				expect(
					isWebhookEndpointDueForDisable(
						rule,
						failure,
						new Date(failingSince!.getTime() + 25 * HOUR_MS),
					),
				).toBe(true);

				const later = new Date(Date.now() + 30 * 60_000);
				const earlier = new Date(Date.now() + 5 * 60_000);
				await internal.throttleWebhookEndpoint(endpointId, later);
				await internal.throttleWebhookEndpoint(endpointId, earlier);
				const throttled =
					await internal.findWebhookEndpointSigningState(endpointId);
				expect(throttled).toMatchObject({
					consecutive_failures: 3,
					is_active: true,
				});
				expect(throttled!.throttled_until!.getTime()).toBe(later.getTime());

				const disabled = await disableWebhookEndpoint(
					context,
					endpoint.id,
					WebhookEndpointDisabledReason.FAILING,
					{
						failingSince,
						lastStatusCode: 500,
						requestId: "req_billing_features",
					},
				);
				expect(disabled).toMatchObject({
					is_active: false,
					disabled_reason: WebhookEndpointDisabledReason.FAILING,
				});
				expect(disabled!.disabled_at).not.toBeNull();
				expect(
					await disableWebhookEndpoint(
						context,
						endpoint.id,
						WebhookEndpointDisabledReason.FAILING,
						{ failingSince, lastStatusCode: 500, requestId: "req_again" },
					),
				).toBeNull();

				expect(
					await internal.findWebhookDeliveryById(secondDelivery!.id),
				).toMatchObject({
					status: WebHookStatus.FAILED,
					error: expect.stringContaining("Endpoint disabled"),
				});
				const [disabledEvent] = await backend.query(
					"select type, object_id from events where type = $1 and object_id = $2",
					[EventsEnum.WEBHOOK_ENDPOINT_DISABLED, endpointId],
				);
				expect(disabledEvent).toMatchObject({
					type: EventsEnum.WEBHOOK_ENDPOINT_DISABLED,
					object_id: endpointId,
				});
				const [audit] = await backend.query(
					"select action, actor_type from audit_logs where object_type = $1 and object_id = $2",
					["webhook_endpoint", endpointId],
				);
				expect(audit).toMatchObject({ action: "UPDATE", actor_type: "SYSTEM" });

				const third = await credit("third");
				expect(
					await internal.findWebhookDeliveriesByEvent(third.event!.id),
				).toEqual([]);

				await internal.resetWebhookEndpointFailures(endpointId);
				expect(
					await internal.findWebhookEndpointSigningState(endpointId),
				).toMatchObject({ consecutive_failures: 0, failing_since: null });
			},
			120_000,
		);

		it.each(DIALECTS)(
			"%s: an M-PESA callback is logged, settled once and purged by retention",
			async (dialect) => {
				const backend = backends[dialect];
				const { internal } = backend;
				const reference = `TX${next()}`;
				const body = {
					TransID: reference,
					TransAmount: "500.00",
					BillRefNumber: "INV-1",
					nested: { list: [1, 2, 3] },
				};
				const { id } = await internal.createProviderCallback({
					provider: "DARAJA",
					currency: "KES",
					route: "/providers/daraja/c2b/confirmation",
					kind: "c2b_confirmation",
					source_ip: "196.201.214.200",
					headers: { "content-type": "application/json" },
					token_present: true,
					body,
					body_bytes: JSON.stringify(body).length,
					body_sha256: "a".repeat(64),
					body_truncated: false,
					provider_reference: reference,
					provider_code: "0",
					amount: 50_000,
				});

				const received = await internal.findProviderCallbackById(id);
				expect(received).toMatchObject({
					provider: "DARAJA",
					kind: "c2b_confirmation",
					outcome: ProviderCallbackOutcome.RECEIVED,
					token_present: true,
					body_truncated: false,
					body,
					headers: { "content-type": "application/json" },
					provider_reference: reference,
					amount: 50_000,
					processed_at: null,
				});

				expect(
					await internal.updateProviderCallback(
						id,
						{
							outcome: ProviderCallbackOutcome.PROCESSED,
							outcome_code: "settled",
							http_status: 200,
							response_body: { ResultCode: 0, ResultDesc: "Accepted" },
							receipt_number: "QGH12345",
							processed_at: new Date(),
						},
						{ fromOutcomes: [ProviderCallbackOutcome.RECEIVED] },
					),
				).toBe(true);
				expect(
					await internal.updateProviderCallback(
						id,
						{ outcome: ProviderCallbackOutcome.DUPLICATE },
						{ fromOutcomes: [ProviderCallbackOutcome.RECEIVED] },
					),
				).toBe(false);
				expect(await internal.findProviderCallbackById(id)).toMatchObject({
					outcome: ProviderCallbackOutcome.PROCESSED,
					outcome_code: "settled",
					http_status: 200,
					response_body: { ResultCode: 0, ResultDesc: "Accepted" },
					receipt_number: "QGH12345",
				});

				const listed = await internal.listProviderCallbacks(
					50,
					undefined,
					undefined,
					{ outcome: ProviderCallbackOutcome.PROCESSED },
				);
				expect(listed.data.map((row) => row.id)).toContain(
					addPrefix("provider_callbacks", id),
				);
				const received2 = await internal.listProviderCallbacks(
					50,
					undefined,
					undefined,
					{ outcome: ProviderCallbackOutcome.RECEIVED },
				);
				expect(received2.data.map((row) => row.id)).not.toContain(
					addPrefix("provider_callbacks", id),
				);

				await patch(backend, "provider_callbacks", id, {
					created_at: new Date(Date.now() - 100 * DAY_MS),
				});
				const counts = await runRetentionPurge(backend.context, {
					now: new Date(),
					retention: resolveRetentionOptions({ callbackLogDays: 90 }),
					batchSize: 10,
					maxBatches: 3,
				});
				expect(counts.provider_callbacks).toBe(1);
				expect(await internal.findProviderCallbackById(id)).toBeNull();
			},
			120_000,
		);

		it.each(DIALECTS)(
			"%s: retention redacts old delivery payloads and deletes old finished deliveries",
			async (dialect) => {
				const backend = backends[dialect];
				const { adapter, internal } = backend;
				const endpoint = await internal.createWebhookEndpoint(
					withEndpointSecret(
						webhookEndpointCreateRequestSchema.parse({
							url: `https://retention.example.com/${next()}`,
							enabled_events: [EventsEnum.CUSTOMER_BALANCE_TRANSACTION_CREATED],
							api_version: DEFAULT_VERSION,
						}),
					),
				);
				const customer = await seedCustomer(backend);
				const customerId = stripPrefix(customer.id);

				const seedDelivery = async (status: WebHookStatus, ageDays: number) => {
					const movement = await creditBalance(
						internal,
						adapter,
						{
							currency: "KES",
							customerId,
							type: "ADJUSTMENT",
							amount: 10,
							idempotencyKey: `retention-${next()}`,
						},
						writer,
					);
					const [delivery] = await internal.findWebhookDeliveriesByEvent(
						movement.event!.id,
					);
					await internal.updateWebhookDeliveryStatusIfCurrent(
						delivery!.id,
						[WebHookStatus.PENDING],
						{
							status,
							status_code: status === WebHookStatus.FAILED ? 500 : 200,
							response_body: "response body",
							attempts: 1,
						},
					);
					const backdated = new Date(Date.now() - ageDays * DAY_MS);
					await patch(backend, "webhook_deliveries", delivery!.id, {
						created_at: backdated,
					});
					await patch(backend, "events", movement.event!.id, {
						created_at: backdated,
					});
					return delivery!.id;
				};

				const oldFailed = await seedDelivery(WebHookStatus.FAILED, 100);
				const midSucceeded = await seedDelivery(WebHookStatus.SUCCEEDED, 40);
				const fresh = await seedDelivery(WebHookStatus.SUCCEEDED, 1);

				const counts = await runRetentionPurge(backend.context, {
					now: new Date(),
					retention: resolveRetentionOptions({
						webhookPayloadDays: 30,
						webhookDeliveryDays: 90,
					}),
					batchSize: 10,
					maxBatches: 3,
				});
				expect(counts).toMatchObject({
					webhook_delivery_payloads: 2,
					webhook_deliveries: 1,
				});
				expect(counts.event_data).toBeGreaterThanOrEqual(2);

				expect(await internal.findWebhookDeliveryById(oldFailed)).toBeNull();
				const redacted = await internal.findWebhookDeliveryById(midSucceeded);
				expect(redacted).toMatchObject({
					status: WebHookStatus.SUCCEEDED,
					response_body: null,
					payload: { type: EventsEnum.CUSTOMER_BALANCE_TRANSACTION_CREATED },
				});
				expect(redacted!.payload.data).toBeUndefined();
				expect(redacted!.payload_redacted_at).not.toBeNull();
				const untouched = await internal.findWebhookDeliveryById(fresh);
				expect(untouched).toMatchObject({
					response_body: "response body",
					payload_redacted_at: null,
				});
				expect(untouched!.payload.data).toBeDefined();
			},
			120_000,
		);

		it.each(DIALECTS)(
			"%s: dunning picks up a past-due invoice and follows the reminder cadence",
			async (dialect) => {
				const backend = backends[dialect];
				const { internal } = backend;
				const customer = await seedCustomer(backend);

				const invoice = await internal.createInvoice({
					currency: "KES",
					customer_id: customer.id,
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
				});
				const dueDate = new Date(Date.now() - 5 * DAY_MS);
				await patch(backend, "invoices", invoice.id, {
					status: InvoiceStatus.OPEN,
					subtotal: 4_000,
					total: 4_000,
					amount_due: 4_000,
					due_date: dueDate,
				});

				const due = await internal.findInvoicesForDunning(new Date(), 100);
				expect(due.map((row) => row.id)).toContain(invoice.id);

				const started = new Date(Date.now() - HOUR_MS);
				const firstStart = await internal.startInvoiceDunning(
					invoice.id,
					started,
				);
				expect(firstStart!.getTime()).toBe(started.getTime());
				const secondStart = await internal.startInvoiceDunning(
					invoice.id,
					new Date(),
				);
				expect(secondStart!.getTime()).toBe(started.getTime());

				expect(
					await internal.claimInvoiceDunningReminder(invoice.id, 1),
				).not.toBeNull();
				expect(
					await internal.claimInvoiceDunningReminder(invoice.id, 1),
				).toBeNull();
				expect(
					await internal.claimInvoiceDunningReminder(invoice.id, 2),
				).not.toBeNull();
				expect(
					await internal.findInvoiceDunningState(invoice.id),
				).toMatchObject({ dunning_reminded_attempt: 2 });

				const stored = await internal.findInvoiceById(invoice.id);
				const dueSeconds = stored!.due_date!;
				expect(dueSeconds).toBe(Math.floor(dueDate.getTime() / 1000));
				const nowSeconds = Math.floor(Date.now() / 1000);
				expect(
					planDunningAction({
						dueDate: dueSeconds,
						attemptCount: 0,
						now: nowSeconds,
					}),
				).toEqual({
					kind: "remind",
					stage: "overdue",
					attemptCount: 3,
					nextAttemptAt: nextReminderCheckAt({
						dueDate: dueSeconds,
						attemptCount: 3,
					}),
				});
				expect(
					planDunningAction({
						dueDate: dueSeconds,
						attemptCount: 3,
						now: nowSeconds,
					}),
				).toEqual({
					kind: "wait",
					nextAttemptAt: dueSeconds + 7 * 86_400,
				});

				const product = await internal.createProduct(
					productCreateRequestSchema.parse({
						name: `Dunning plan ${next()}`,
						type: Product.SERVICE,
					}),
				);
				const price = await internal.createPrice(
					priceCreateSchema.parse({
						product_id: product.id,
						unit_amount: 1_000,
						currency: Currency.KES,
						type: Price.RECURRING,
						billing_interval: "MONTH",
						billing_interval_count: 1,
					}),
				);
				const subscriber = await seedCustomer(backend);
				const subscription = await internal.createSubscription({
					customer_id: subscriber.id,
					items: [{ price_id: price.id, quantity: 1 }],
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
					cancel_at_period_end: false,
				});
				await patch(backend, "subscriptions", subscription.id, {
					status: SubscriptionStatus.PAST_DUE,
				});
				const renewal = await internal.createInvoice({
					currency: "KES",
					customer_id: subscriber.id,
					subscription_id: subscription.id,
					collection_method: CollectionMethod.SEND_INVOICE,
				});
				const nextAttempt = new Date(Date.now() + 2 * HOUR_MS);
				await patch(backend, "invoices", renewal.id, {
					status: InvoiceStatus.OPEN,
					subtotal: 1_000,
					total: 1_000,
					amount_due: 1_000,
					attempt_count: 1,
					next_payment_attempt: nextAttempt,
				});

				const candidates = await internal.findSubscriptionsDueForDunning(100);
				expect(candidates).toContainEqual({
					subscription_id: subscription.id,
					invoice_id: renewal.id,
					attempt_count: 1,
					next_payment_attempt: expect.any(Date),
					dunning: null,
				});
				const reminders = await internal.findInvoicesDueForDunningReminder(
					resolveDunningConfig({
						retryDelaysDays: [1, 2, 3, 4],
						retryHours: { start: 0, end: 24 },
						emails: { retryUpcoming: { leadHours: 3 } },
					}),
					100,
				);
				expect(reminders).toContainEqual({
					subscription_id: subscription.id,
					invoice_id: renewal.id,
					attempt: 2,
					next_payment_attempt: expect.any(Date),
					remind_at: expect.any(Date),
				});
				expect(
					await internal.findInvoicesDueForDunningReminder(
						resolveDunningConfig({
							retryDelaysDays: [1, 2, 3, 4],
							retryHours: { start: 0, end: 24 },
							emails: { retryUpcoming: { leadHours: 1 } },
						}),
						100,
					),
				).not.toContainEqual(
					expect.objectContaining({ invoice_id: renewal.id }),
				);
			},
			120_000,
		);
	},
);
