import {
	DeltaStrategy,
	Ingestion,
	type IngestionError,
	type MeterEvent,
} from "@senly/ingestion";
import {
	BillingInterval,
	CollectionMethod,
	Currency,
	Price,
	Product,
	UsageAggregation,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { runWithTransaction } from "@/core/context/transaction";
import { stripPrefix } from "@/core/db/utils";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const HOUR_MS = 60 * 60 * 1000;
const EXPECTED_UNITS = 3_852_516_353;
const PACKAGE_SIZE = 1_000_000;
const UNIT_AMOUNT = 100;
const EXPECTED_INVOICE_TOTAL =
	Math.ceil(EXPECTED_UNITS / PACKAGE_SIZE) * UNIT_AMOUNT;

describe.skipIf(skip !== null)(
	"split usage records end-to-end metering, rollup rebuild and invoicing (real PostgreSQL)",
	() => {
		let kit: TestDatabase;

		beforeAll(async () => {
			kit = await createTestDatabase();
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		test.each([
			[
				"order before order:1",
				[
					{ value: 3_000_000_000, id: "order" },
					{ value: 852_516_353, id: "order:1" },
				],
			],
			[
				"order:1 before order",
				[
					{ value: 852_516_353, id: "order:1" },
					{ value: 3_000_000_000, id: "order" },
				],
			],
		] as const)(
			"preserves all 3,852,516,353 units across raw events, rebuilt rollups and invoice without duplicating on replay (%s)",
			async (_, readings) => {
				const externalId = `ext_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
				const customer = await kit.internalAdapter.createCustomer({
					email: `${externalId}@example.com`,
					first_name: "Wanjiru",
					phone_number: "+254700001234",
					external_id: externalId,
				});
				const meter = await kit.internalAdapter.createMeter({
					name: "Data bytes",
					slug: "data-bytes",
					event_name: "wifi.session",
					aggregation: UsageAggregation.SUM,
					aggregation_property: "bytes",
					active: true,
				});
				const product = await kit.internalAdapter.createProduct(
					productCreateRequestSchema.parse({
						name: "Metered Wi-Fi",
						type: Product.SERVICE,
					}),
				);
				const price = await kit.internalAdapter.createPrice(
					priceCreateSchema.parse({
						product_id: product.id,
						unit_amount: UNIT_AMOUNT,
						currency: Currency.KES,
						type: Price.METERED,
						meter_id: meter.id,
						billing_interval: BillingInterval.MONTH,
						billing_interval_count: 1,
						pricing_model: "PACKAGE",
						transform_quantity: { divide_by: PACKAGE_SIZE, round: "UP" },
					}),
				);
				const sub = await kit.internalAdapter.createSubscription({
					customer_id: customer.id,
					items: [{ price_id: price.id, quantity: 1 }],
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
					cancel_at_period_end: false,
				});

				const start = new Date(Date.now() - 24 * HOUR_MS);
				const end = new Date(Date.now() + 24 * HOUR_MS);
				const recordedAt = Date.now() - 2 * HOUR_MS;
				await kit.pool.query(
					"update subscriptions set current_period_start = $2, current_period_end = $3 where id = $1",
					[stripPrefix(sub.id), start, end],
				);

				const errors: IngestionError[] = [];
				const sendReadings = async () => {
					const ingestion = Ingestion({
						billing: {
							meterEvents: {
								batch: async ({
									events,
								}: {
									events: readonly MeterEvent[];
								}) => {
									for (const event of events) {
										const existing =
											await kit.internalAdapter.findUsageEventByIdempotencyKey(
												stripPrefix(customer.id),
												event.event_name,
												event.idempotency_key,
											);
										if (existing) {
											const samePayload =
												existing.event_name === event.event_name &&
												JSON.stringify(existing.properties) ===
													JSON.stringify(event.properties);
											if (!samePayload) {
												throw Object.assign(
													new Error("IDEMPOTENCY_KEY_REUSE"),
													{
														statusCode: 422,
													},
												);
											}
											continue;
										}
										await kit.internalAdapter.createUsageEvent({
											event_name: event.event_name,
											external_customer_id: event.external_customer_id,
											properties: event.properties,
											idempotency_key: event.idempotency_key,
											timestamp:
												event.timestamp instanceof Date
													? event.timestamp
													: new Date(event.timestamp),
										});
									}
									return { data: events };
								},
							},
						},
						onError: (error) => errors.push(error),
					});
					const client = ingestion
						.strategy(new DeltaStrategy({ property: "bytes" }))
						.ingest("wifi.session")
						.client({ externalCustomerId: externalId, device: "dev" });
					for (const reading of readings) {
						await client.record(reading.value, {
							id: reading.id,
							at: recordedAt,
						});
					}
					await ingestion.close();
				};

				await sendReadings();
				await sendReadings();
				expect(errors).toEqual([]);

				const rawRow = await kit.pool.query<{ total: string; count: string }>(
					"select coalesce(sum((properties->>'bytes')::bigint), 0)::text as total, count(*)::text as count from usage_events where customer_id = $1",
					[stripPrefix(customer.id)],
				);
				expect(Number(rawRow.rows[0]?.total)).toBe(EXPECTED_UNITS);
				expect(Number(rawRow.rows[0]?.count)).toBe(3);

				const rawUsage = await kit.internalAdapter.getMeterUsage(
					meter.id,
					stripPrefix(customer.id),
					start,
					end,
				);
				expect(rawUsage.measured_usage).toBe(EXPECTED_UNITS);

				await kit.internalAdapter.rebuildMeterUsageRollups(
					stripPrefix(meter.id),
					stripPrefix(customer.id),
					true,
				);
				const rebuiltUsage = await kit.internalAdapter.getMeterUsage(
					meter.id,
					stripPrefix(customer.id),
					start,
					end,
				);
				expect(rebuiltUsage.measured_usage).toBe(EXPECTED_UNITS);

				await kit.pool.query(
					"update subscriptions set current_period_start = $2, current_period_end = $3 where id = $1",
					[
						stripPrefix(sub.id),
						end,
						new Date(end.getTime() + 30 * 24 * HOUR_MS),
					],
				);
				const invoice = await runWithTransaction(kit.adapter, async () => {
					const created = await kit.internalAdapter.createRenewalInvoice(
						stripPrefix(sub.id),
						{ start, end },
					);
					expect(created).not.toBeNull();
					return kit.internalAdapter.finalizeInvoice(stripPrefix(created!.id));
				});
				expect(invoice).toMatchObject({
					status: "OPEN",
					total: EXPECTED_INVOICE_TOTAL,
					amount_due: EXPECTED_INVOICE_TOTAL,
				});
				expect(invoice?.lines[0]?.description).toContain(
					`${EXPECTED_UNITS} measured units`,
				);
			},
		);
	},
);
