import {
	CollectionMethod,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
	Price,
	Product,
	TestClockStatus,
} from "@senly/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { startSubscriptionProrationAutoCharge } from "@/core/api/routes/subscriptions/index";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { stripPrefix } from "@/core/db/utils";
import { attemptSendJobId } from "@/core/queue/queues/jobs";
import { handlePaymentCallbackDurable } from "@/core/queue/workers/payments";
import {
	priceCreateSchema,
	productCreateRequestSchema,
	subscriptionItemCreateSchema,
} from "@/core/schemas";
import { SUBSCRIPTION_PRORATION_UPDATE_PURPOSE } from "@/core/subscriptions/proration";
import type { PaymentContext } from "@/core/types/context";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import { seedStkRound } from "../support/stk-prompt-attempts";

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60_000;
const purposes = new Set([SUBSCRIPTION_PRORATION_UPDATE_PURPOSE]);

type Added = {
	name: string;
	data: {
		data: { attempt_id: string; payment_intent_id: string; network: string };
	};
	opts: { jobId?: string; delay?: number };
};

describe.skipIf(integrationUnavailableReason() !== null)(
	"proration prompt spacing (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let added: Added[];
		let context: PaymentContext;
		let seq = 0;

		beforeAll(async () => {
			kit = await createTestDatabase();
			const noop = () => {};
			const registry = createTestPaymentRegistry();
			context = partialFake<PaymentContext & { requestId: string }>({
				options: { version: DEFAULT_VERSION },
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: createInternalAdapter(kit.adapter, {
					instanceSecret: "pg-harness-instance-secret-0123456789abcdef",
					paymentRegistry: () => registry,
				}),
				internalQueues: {
					payment: {
						add: async (name, data, opts) => {
							if (data.type === "attempt_send") {
								added.push({
									name,
									data: {
										data: {
											attempt_id: data.data.attempt_id,
											payment_intent_id: data.data.payment_intent_id ?? "",
											network: data.data.network ?? "",
										},
									},
									opts: { jobId: opts?.jobId, delay: opts?.delay },
								});
							}
							return { id: opts?.jobId };
						},
					},
				},
				paymentRegistry: registry,
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "proration-spacing-test",
				plugins: [],
				pluginEvents: {},
				logger: { info: noop, warn: noop, error: noop },
			});
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		}, 120_000);

		beforeEach(async () => {
			await kit.reset();
			added = [];
		});

		const newPrice = async () => {
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Plan ${(seq += 1)}`,
					type: Product.SERVICE,
				}),
			);
			return kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: 30_000,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
		};

		const seedCustomer = async (methodPhone: string) => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `spacing-${(seq += 1)}@example.com`,
				first_name: "Achieng",
				phone_number: `+2547${String((seq += 1)).padStart(8, "0")}`,
			});
			const method = await kit.internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				payer: { type: "phone", value: methodPhone },
				provider: "DARAJA",
			});
			return { customer, method };
		};

		const seedSubscription = async (invoices: number, phone?: string) => {
			const owner = await seedCustomer(
				phone ?? `+2547${String((seq += 1)).padStart(8, "0")}`,
			);
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: owner.customer.id,
				items: [{ price_id: (await newPrice()).id, quantity: 1 }],
				payment_method_id: owner.method.id,
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
				cancel_at_period_end: false,
			});
			await kit.pool.query(
				"update subscriptions set status = 'ACTIVE', current_period_start = $2, current_period_end = $3 where id = $1",
				[
					stripPrefix(subscription.id),
					new Date(Date.now() - 15 * DAY_MS),
					new Date(Date.now() + 15 * DAY_MS),
				],
			);
			for (let index = 0; index < invoices; index += 1) {
				await kit.internalAdapter.createSubscriptionItem(
					subscriptionItemCreateSchema.parse({
						subscription_id: subscription.id,
						price_id: (await newPrice()).id,
						quantity: 1,
						proration_behavior: "ALWAYS_INVOICE",
					}),
				);
			}
			await kit.pool.query(
				"update invoices set status = 'OPEN' where subscription_id = $1 and description = 'Proration adjustment'",
				[stripPrefix(subscription.id)],
			);
			return subscription;
		};

		const prorationIntentIds = async (subscriptionId: string) => {
			const { rows } = await kit.pool.query<{ id: string }>(
				`select pi.id from invoices i join payment_intents pi on pi.id = i.payment_intent_id
				 where i.subscription_id = $1 and i.description = 'Proration adjustment'
				 order by i.created_at, i.id`,
				[stripPrefix(subscriptionId)],
			);
			return rows.map((row) => row.id);
		};

		const charge = (subscriptionId: string) =>
			startSubscriptionProrationAutoCharge(
				{ context },
				subscriptionId,
				purposes,
			);

		const delays = () => added.map((job) => job.opts.delay ?? 0);

		const expectDelays = (actual: number[], count: number) => {
			expect(actual).toHaveLength(count);
			actual.forEach((delay, index) => {
				if (index === 0) return expect(delay).toBe(0);
				expect(delay).toBeGreaterThanOrEqual(index * MINUTE_MS - 1000);
				expect(delay).toBeLessThanOrEqual(index * MINUTE_MS + index * 1500);
			});
		};

		it("queues three proration prompts with no delay, then 60 s, then 120 s, under their usual job ids", async () => {
			const subscription = await seedSubscription(3);
			await charge(subscription.id);

			expectDelays(delays(), 3);
			expect(added.map((job) => job.name)).toEqual(
				added.map(() => "payment:attempt_send"),
			);
			expect(added.map((job) => job.opts.jobId)).toEqual(
				added.map((job) => attemptSendJobId(job.data.data.attempt_id)),
			);
			expect(
				added.every((job) => job.data.data.attempt_id.startsWith("pat_")),
			).toBe(true);
		}, 60_000);

		it("prompts all five open proration invoices at 60 s steps", async () => {
			const subscription = await seedSubscription(5);
			await charge(subscription.id);

			expect(
				new Set(added.map((job) => job.data.data.payment_intent_id)).size,
			).toBe(5);
			expectDelays(delays(), 5);
		}, 90_000);

		it("queues every prompt without delay for a test-clock subscription", async () => {
			const subscription = await seedSubscription(3);
			// SAFETY: inserting into test_clocks always returns the created record with an id column.
			const clock = (await kit.adapter.create({
				model: "test_clocks",
				data: {
					name: "spacing",
					frozen_time: new Date("2026-01-01T00:00:00.000Z"),
					status: TestClockStatus.READY,
					outcome_queue: {},
					simulated_results: {},
					updated_at: new Date("2026-01-01T00:00:00.000Z"),
				},
			})) as { id: string };
			await kit.pool.query(
				"update payment_intents set test_clock_id = $1 where id = any($2)",
				[clock.id, await prorationIntentIds(subscription.id)],
			);
			await charge(subscription.id);

			expect(delays()).toEqual([0, 0, 0]);
		}, 60_000);

		it("does not let an invoice skipped as already PROCESSING shift the next prompt's delay", async () => {
			const subscription = await seedSubscription(3);
			const [skipped] = await prorationIntentIds(subscription.id);
			await kit.pool.query(
				"update payment_intents set status = 'PROCESSING', updated_at = now() - interval '1 hour' where id = $1",
				[skipped],
			);
			await charge(subscription.id);

			expect(
				added.some((job) => job.data.data.payment_intent_id.endsWith(skipped!)),
			).toBe(false);
			expectDelays(delays(), 2);
		}, 60_000);

		it("waits 60 s after a prompt that is still PROCESSING when a later plan change is charged", async () => {
			const subscription = await seedSubscription(1);
			await charge(subscription.id);
			await kit.internalAdapter.createSubscriptionItem(
				subscriptionItemCreateSchema.parse({
					subscription_id: subscription.id,
					price_id: (await newPrice()).id,
					quantity: 1,
					proration_behavior: "ALWAYS_INVOICE",
				}),
			);
			await kit.pool.query(
				"update invoices set status = 'OPEN' where subscription_id = $1 and description = 'Proration adjustment' and status <> 'OPEN'",
				[stripPrefix(subscription.id)],
			);
			await charge(subscription.id);

			expectDelays(delays(), 2);
		}, 60_000);

		it("spaces prompts for two subscriptions that share one phone", async () => {
			const phone = "+254700123456";
			const first = await seedSubscription(1, phone);
			const second = await seedSubscription(1, phone);
			await charge(first.id);
			await charge(second.id);

			expectDelays(delays(), 2);
		}, 60_000);

		it("adds no delay behind a PROCESSING intent last updated more than 60 s ago", async () => {
			const phone = "+254700654321";
			const stale = await seedSubscription(1, phone);
			const fresh = await seedSubscription(1, phone);
			await kit.pool.query(
				"update payment_intents set status = 'PROCESSING', updated_at = now() - interval '5 minutes' where id = any($1)",
				[await prorationIntentIds(stale.id)],
			);
			await charge(fresh.id);

			expect(delays()).toEqual([0]);
		}, 60_000);

		it("ends with both proration invoices PAID after two spaced prompts succeed", async () => {
			const subscription = await seedSubscription(2);
			await charge(subscription.id);
			const [firstGap, secondGap] = delays();
			expect(firstGap).toBe(0);
			expect(secondGap).toBeGreaterThanOrEqual(MINUTE_MS - 1000);

			for (const [index, job] of added.entries()) {
				const intent = await kit.internalAdapter.findPaymentIntentById(
					job.data.data.payment_intent_id,
				);
				await handlePaymentCallbackDurable(
					{
						provider: "DARAJA",
						provider_account_id: "600000",
						payment_intent_id: intent!.id,
						provider_transaction_id: `ws_CO_spacing_${index}`,
						provider_event_id: `EVT_SPACING_${index}`,
						provider_event_payload_hash: `hash_spacing_${index}`,
						result_code: 0,
						result_description: "Success",
						amount: intent!.amount,
					},
					context,
					kit.internalAdapter,
					kit.adapter,
					DEFAULT_VERSION,
				);
			}

			const { rows } = await kit.pool.query<{ status: string }>(
				"select status from invoices where subscription_id = $1 and description = 'Proration adjustment'",
				[stripPrefix(subscription.id)],
			);
			expect(rows.map((row) => row.status)).toEqual([
				InvoiceStatus.PAID,
				InvoiceStatus.PAID,
			]);
		}, 60_000);

		describe("findUnconfirmedPaymentInitiations", () => {
			const FIVE_MIN_MS = 5 * MINUTE_MS;

			const seedProcessing = async (options: {
				updatedAgoMs: number;
				notBeforeInMs?: number;
				notBeforeOnOlderRound?: boolean;
			}) => {
				const { customer } = await seedCustomer(
					`+2547${String((seq += 1)).padStart(8, "0")}`,
				);
				const intent = await kit.internalAdapter.createPaymentIntent({
					amount: 1500,
					currency: Currency.KES,
					phone_number: "+254700000000",
					customer_id: customer.id,
					provider: "DARAJA",
				});
				await kit.pool.query(
					"update payment_intents set status = 'PROCESSING' where id = $1",
					[stripPrefix(intent.id)],
				);
				const notBefore =
					options.notBeforeInMs === undefined
						? undefined
						: new Date(Date.now() + options.notBeforeInMs);
				await seedStkRound(kit, intent.id, notBefore);
				if (options.notBeforeOnOlderRound) await seedStkRound(kit, intent.id);
				await kit.pool.query(
					"update payment_intents set updated_at = $2 where id = $1",
					[stripPrefix(intent.id), new Date(Date.now() - options.updatedAgoMs)],
				);
				return intent.id;
			};

			const unconfirmed = async (limit = 50) =>
				(
					await kit.internalAdapter.findUnconfirmedPaymentInitiations(
						new Date(Date.now() - FIVE_MIN_MS),
						limit,
					)
				).map((intent) => intent.id);

			it("skips a delayed intent whose not-before is within the last 5 minutes", async () => {
				const delayed = await seedProcessing({
					updatedAgoMs: 10 * MINUTE_MS,
					notBeforeInMs: -2 * MINUTE_MS,
				});
				expect(await unconfirmed()).not.toContain(delayed);
			});

			it("skips a delayed intent whose not-before is still in the future", async () => {
				const waiting = await seedProcessing({
					updatedAgoMs: 10 * MINUTE_MS,
					notBeforeInMs: 3 * MINUTE_MS,
				});
				expect(await unconfirmed()).not.toContain(waiting);
			});

			it("returns a delayed intent once its not-before is older than 5 minutes", async () => {
				const overdue = await seedProcessing({
					updatedAgoMs: 12 * MINUTE_MS,
					notBeforeInMs: -6 * MINUTE_MS,
				});
				expect(await unconfirmed()).toContain(overdue);
			});

			it("ignores a not-before recorded for an older attempt", async () => {
				const retried = await seedProcessing({
					updatedAgoMs: 10 * MINUTE_MS,
					notBeforeInMs: 3 * MINUTE_MS,
					notBeforeOnOlderRound: true,
				});
				expect(await unconfirmed()).toContain(retried);
			});

			it("returns a due intent even when more than limit not-yet-due rows are older", async () => {
				for (let index = 0; index < 3; index += 1) {
					await seedProcessing({
						updatedAgoMs: (30 - index) * MINUTE_MS,
						notBeforeInMs: 10 * MINUTE_MS,
					});
				}
				const due = await seedProcessing({ updatedAgoMs: 8 * MINUTE_MS });

				expect(await unconfirmed(2)).toEqual([due]);
			});
		});
	},
);
