import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import {
	CheckoutSessionMode,
	CheckoutSessionStatus,
	Currency,
	PaymentIntentStatus,
	Price,
	Product,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";
import * as z from "zod";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	createCheckoutSession,
	expireCheckoutSession,
	listCheckoutSessions,
	retrieveCheckoutSession,
} from "@/core/api/routes/checkout-sessions/index";
import { confirmPaymentIntent } from "@/core/api/routes/payment-intents/index";
import { sweepExpiredCheckoutSessions } from "@/core/checkout/expire-session";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { createQueues } from "@/core/queue/queues/queue.config";
import { createRuntimeEvents } from "@/core/runtime/events";
import type { CheckoutSessionResponse } from "@/core/schemas";
import {
	MAX_CHECKOUT_SESSION_LINE_ITEMS,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type {
	InternalQueues,
	PaymentCallbackJobData,
} from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { createSettlementFixture } from "@/test-support/configured-settlement";
import type {
	DirectEndpoint,
	DirectEndpointInput,
} from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const { initiateConfiguredPrompt, settleConfiguredPrompt, settlementRegistry } =
	await createSettlementFixture();

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

type CheckoutSessionBody = {
	mode: string;
	customer_id: string;
	success_url: string;
	cancel_url: string;
	line_items: Array<{ price_id: string; quantity: number }>;
};

const errorStatusSchema = z.object({ statusCode: z.number().optional() });

// STRUCTURAL: Promise rejection handler; unwraps EndpointError and checks for ApiError.
const apiErrorOf = (error: unknown) => {
	const cause = error instanceof EndpointError ? error.cause : error;
	return cause instanceof ApiError ? cause : null;
};

// STRUCTURAL: Promise rejection handler; reads statusCode from EndpointError or validation errors.
const statusCodeOf = (caught: unknown): number | undefined => {
	const cause = caught instanceof EndpointError ? caught.cause : caught;
	const parsed = errorStatusSchema.safeParse(cause);
	return parsed.success ? parsed.data.statusCode : undefined;
};

const mulberry32 = (seed: number) => () => {
	seed = (seed + 0x6d2b79f5) | 0;
	let t = seed;
	t = Math.imul(t ^ (t >>> 15), t | 1);
	t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
	return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const dayAfter = () => new Date(Date.now() + 25 * 60 * 60 * 1000);

describe.skipIf(skip !== null)(
	"checkout sessions under stress (real PostgreSQL + Redis)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase(undefined, () => settlementRegistry);
			redis = await createTestRedis();
			queues = createQueues({
				connection: redis.connection,
				prefix: `test-checkout-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
			context = partialFake<PaymentContext & { requestId: string }>({
				options: { version: DEFAULT_VERSION },
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: queues,
				runtimeEvents: createRuntimeEvents(),
				requestId: "checkout-stress-test",
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					logWarning: () => {},
					error: () => {},
				},
				paymentRegistry: settlementRegistry,
			});
		}, 120_000);

		afterAll(async () => {
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await redis?.teardown();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			await queues.payment.obliterate({ force: true });
		});

		// STRUCTURAL: type-erased direct-call wrapper for checkout and payment endpoints with varied route shapes.
		const call = (endpoint: unknown, input: DirectEndpointInput) => {
			// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
			const run = endpoint as DirectEndpoint;
			return run({ context, ...input });
		};

		const create = (body: CheckoutSessionBody, key = randomUUID()) => {
			// SAFETY: createCheckoutSession resolves to CheckoutSessionResponse on success.
			return call(createCheckoutSession(rateLimiters), {
				body,
				headers: { "idempotency-key": key },
			}) as Promise<CheckoutSessionResponse>;
		};

		const expire = (id: string) => {
			// SAFETY: expireCheckoutSession resolves to CheckoutSessionResponse on success.
			return call(expireCheckoutSession(rateLimiters), {
				params: { id: addPrefix("checkout_sessions", id) },
			}) as Promise<CheckoutSessionResponse>;
		};

		let seq = 0;
		const seedCustomer = async () => {
			seq += 1;
			return kit.internalAdapter.createCustomer({
				email: `checkout-stress-${Date.now()}-${seq}@example.com`,
				first_name: "Achieng",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
		};

		const seedPrices = async (count: number, type = Price.ONE_TIME) => {
			seq += 1;
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Pack ${Date.now()}-${seq}`,
					type: Product.SERVICE,
				}),
			);
			const cadence =
				type === Price.RECURRING
					? { billing_interval: "MONTH", billing_interval_count: 1 }
					: {};
			const prices = [];
			for (let index = 0; index < count; index += 1) {
				prices.push(
					await kit.internalAdapter.createPrice(
						priceCreateSchema.parse({
							product_id: product.id,
							unit_amount: 1_000 + index * 100,
							currency: Currency.KES,
							type,
							...cadence,
						}),
					),
				);
			}
			return prices;
		};

		const priceAt = <T>(prices: T[], index: number): T => {
			const price = prices[index];
			if (price === undefined) {
				throw new Error(`seedPrices returned no price at ${index}`);
			}
			return price;
		};

		const seedPrice = async () => priceAt(await seedPrices(1), 0);

		const bodyFor = (
			customerId: string,
			priceIds: string[],
			mode: string = CheckoutSessionMode.PAYMENT,
		) => ({
			mode,
			customer_id: customerId,
			success_url: "/billing/success",
			cancel_url: "/billing/cancel",
			line_items: priceIds.map((price_id) => ({ price_id, quantity: 1 })),
		});

		const seedPaidSession = async (status: PaymentIntentStatus) => {
			const customer = await seedCustomer();
			const price = await seedPrice();
			const session = await kit.internalAdapter.createCheckoutSession({
				currency: "KES",
				mode: CheckoutSessionMode.PAYMENT,
				customer_id: stripPrefix(customer.id),
				customer_email: customer.email,
				success_url: "/billing/success",
				cancel_url: "/billing/cancel",
				line_items: [{ price_id: stripPrefix(price.id), quantity: 1 }],
				metadata: { _senly_benefit_ids: [] },
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 1_000,
				currency: Currency.KES,
				phone_number: customer.phone_number ?? "+254700000000",
				customer_id: stripPrefix(customer.id),
				provider: "daraja",
				metadata: { checkout_session_id: session.id },
			});
			await kit.internalAdapter.updateCheckoutSession(stripPrefix(session.id), {
				payment_intent_id: stripPrefix(intent.id),
			});
			await kit.pool.query(
				"update payment_intents set status = $2 where id = $1",
				[
					stripPrefix(intent.id),
					status === PaymentIntentStatus.FAILED
						? PaymentIntentStatus.PROCESSING
						: status,
				],
			);
			if (
				status === PaymentIntentStatus.FAILED ||
				status === PaymentIntentStatus.PROCESSING
			) {
				const job = success(stripPrefix(intent.id));
				await initiateConfiguredPrompt(context, job);
				if (status === PaymentIntentStatus.FAILED) {
					await callback({
						...job,
						result_code: 1032,
						provider_event_id: "decline-" + job.provider_event_id,
					});
					await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
						intent.id,
						[PaymentIntentStatus.REQUIRES_CONFIRMATION],
						{ status: PaymentIntentStatus.FAILED },
					);
				}
			}
			return {
				sessionId: stripPrefix(session.id),
				intentId: stripPrefix(intent.id),
			};
		};

		const success = (
			intentId: string,
			eventId = `EVT_${intentId}`,
		): PaymentCallbackJobData => ({
			provider: "daraja",
			provider_account_id: "600000",
			payment_intent_id: intentId,
			provider_transaction_id: `ws_CO_${intentId}`,
			provider_event_id: eventId,
			provider_event_payload_hash: `hash_${eventId}`,
			result_code: 0,
			result_description: "The service request is processed successfully.",
			amount: 1_000,
		});

		const callback = (data: PaymentCallbackJobData) =>
			settleConfiguredPrompt(context, data);

		const sessionStatus = async (sessionId: string) =>
			(await kit.internalAdapter.findCheckoutSessionById(sessionId))?.status;
		const intentStatus = async (intentId: string) =>
			(await kit.internalAdapter.findPaymentIntentById(intentId))?.status;
		const countRows = async (sql: string, params: unknown[]) => {
			const { rows } = await kit.pool.query<{ n: string }>(sql, params);
			return Number(rows[0]?.n);
		};
		const refundsFor = (intentId: string) =>
			countRows(
				"select count(*) as n from refunds where payment_intent_id = $1",
				[intentId],
			);

		test("50 concurrent creates with one key make one session", async () => {
			const customer = await seedCustomer();
			const prices = await seedPrices(3);
			const body = bodyFor(
				customer.id,
				prices.map((price) => price.id),
			);
			const key = randomUUID();
			const results = await Promise.allSettled(
				Array.from({ length: 50 }, () => create(body, key)),
			);
			const ids = new Set(
				results.flatMap((result) =>
					result.status === "fulfilled" ? [result.value.id] : [],
				),
			);
			for (const result of results) {
				if (result.status === "rejected") {
					expect(apiErrorOf(result.reason)?.statusCode).toBe(409);
				}
			}
			expect(ids.size).toBe(1);
			expect(
				await countRows(
					"select count(*) as n from checkout_sessions where customer_id = $1",
					[stripPrefix(customer.id)],
				),
			).toBe(1);
		});

		test("a reused key with a different body is refused and creates nothing", async () => {
			const customer = await seedCustomer();
			const prices = await seedPrices(2);
			const key = randomUUID();
			await create(bodyFor(customer.id, [priceAt(prices, 0).id]), key);
			const error = await create(
				bodyFor(customer.id, [priceAt(prices, 1).id]),
				key,
			).then(() => null, apiErrorOf);
			expect(error?.statusCode).toBeGreaterThanOrEqual(400);
			expect(error?.statusCode).toBeLessThan(500);
			expect(
				await countRows(
					"select count(*) as n from checkout_sessions where customer_id = $1",
					[stripPrefix(customer.id)],
				),
			).toBe(1);
		});

		test("a replay returns the stored session after its price is archived", async () => {
			const customer = await seedCustomer();
			const price = await seedPrice();
			const key = randomUUID();
			const body = bodyFor(customer.id, [price.id]);
			const first = await create(body, key);
			await kit.pool.query("update prices set active = false where id = $1", [
				stripPrefix(price.id),
			]);
			const replay = await create(body, key);
			expect(replay.id).toBe(first.id);
		});

		test(`a session with ${MAX_CHECKOUT_SESSION_LINE_ITEMS} line items keeps all of them on retrieve`, async () => {
			const customer = await seedCustomer();
			const prices = await seedPrices(MAX_CHECKOUT_SESSION_LINE_ITEMS);
			const created = await create(
				bodyFor(
					customer.id,
					prices.map((price) => price.id),
				),
			);
			expect(created.line_items).toHaveLength(MAX_CHECKOUT_SESSION_LINE_ITEMS);
			// SAFETY: retrieveCheckoutSession resolves to CheckoutSessionResponse on success.
			const retrieved = (await call(retrieveCheckoutSession(rateLimiters), {
				params: { id: created.id },
			})) as CheckoutSessionResponse;
			expect(retrieved.line_items).toHaveLength(
				MAX_CHECKOUT_SESSION_LINE_ITEMS,
			);
		});

		test("a list page returns every line item of every session", async () => {
			const customer = await seedCustomer();
			const prices = await seedPrices(6);
			for (let index = 0; index < 20; index += 1) {
				await create(
					bodyFor(
						customer.id,
						prices.map((price) => price.id),
					),
				);
			}
			// SAFETY: listCheckoutSessions resolves to a page with `data: CheckoutSessionResponse[]`.
			const page = (await call(listCheckoutSessions(rateLimiters), {
				query: { limit: 20, customer_id: customer.id },
			})) as { data: CheckoutSessionResponse[] };
			expect(page.data).toHaveLength(20);
			for (const session of page.data) {
				expect(session.line_items).toHaveLength(6);
			}
		});

		test("a quantity past the integer column is a 400, not a database error", async () => {
			const customer = await seedCustomer();
			const price = await seedPrice();
			const body = {
				...bodyFor(customer.id, [price.id]),
				line_items: [{ price_id: price.id, quantity: 2_147_483_648 }],
			};
			const statusCode = await create(body).then(() => null, statusCodeOf);
			expect(statusCode).toBe(400);
		});

		test("30 concurrent expires succeed once and record one expired event", async () => {
			const customer = await seedCustomer();
			const price = await seedPrice();
			const session = await create(bodyFor(customer.id, [price.id]));
			const results = await Promise.allSettled(
				Array.from({ length: 30 }, () => expire(session.id)),
			);
			expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
			expect(
				await countRows(
					"select count(*) as n from events where type = 'checkout_session.expired' and object_id = $1",
					[stripPrefix(session.id)],
				),
			).toBe(1);
		});

		test("expiring a session cancels its unconfirmed payment intent so it cannot be paid", async () => {
			const { sessionId, intentId } = await seedPaidSession(
				PaymentIntentStatus.REQUIRES_CONFIRMATION,
			);
			await expire(sessionId);
			expect(await intentStatus(intentId)).toBe(PaymentIntentStatus.CANCELED);
			const confirmError = await call(confirmPaymentIntent(rateLimiters), {
				params: { id: addPrefix("payment_intents", intentId) },
				query: {},
				body: {},
				headers: { "idempotency-key": randomUUID() },
			}).then(() => null, apiErrorOf);
			expect(confirmError?.statusCode).toBeGreaterThanOrEqual(400);
		});

		test("a session whose STK push is in flight cannot be expired", async () => {
			const { sessionId, intentId } = await seedPaidSession(
				PaymentIntentStatus.PROCESSING,
			);
			const error = await expire(sessionId).then(() => null, apiErrorOf);
			expect(error?.statusCode).toBe(409);
			expect(await sessionStatus(sessionId)).toBe(CheckoutSessionStatus.OPEN);
			await callback(success(intentId));
			expect(await sessionStatus(sessionId)).toBe(
				CheckoutSessionStatus.COMPLETE,
			);
		});

		const charge = { amount: 1_000, currency: Currency.KES };
		const completed = {
			session: CheckoutSessionStatus.COMPLETE,
			intent: PaymentIntentStatus.SUCCEEDED,
			received: charge,
			receipt: "SETTLED",
			captures: 1,
			refunds: [],
		};
		const refunded = {
			...completed,
			session: CheckoutSessionStatus.EXPIRED,
			refunds: [{ ...charge, status: "PROCESSING" }],
		};
		const heldForReview = {
			session: CheckoutSessionStatus.EXPIRED,
			intent: PaymentIntentStatus.CANCELED,
			received: { amount: 0, currency: Currency.KES },
			receipt: "NEEDS_REVIEW",
			captures: 0,
			refunds: [],
		};

		const paymentOutcome = async (sessionId: string, intentId: string) => {
			const intent = await kit.internalAdapter.findPaymentIntentById(intentId);
			if (!intent) throw new Error("Missing checkout payment");
			const { rows: receipts } = await kit.pool.query(
				"select provider_transaction_id, amount, currency, status from payment_receipts where payment_intent_id = $1",
				[intentId],
			);
			expect(receipts).toHaveLength(1);
			expect(receipts[0]).toMatchObject({
				...charge,
				provider_transaction_id: `ws_CO_${intentId}`,
			});
			expect(
				await countRows(
					"select count(*) as n from customer_balance_transactions where customer_id = $1",
					[stripPrefix(intent.customer_id)],
				),
			).toBe(0);
			return {
				session: await sessionStatus(sessionId),
				intent: intent.status,
				received: { amount: intent.amount_received, currency: intent.currency },
				receipt: receipts[0].status,
				captures: await countRows(
					"select count(distinct entry_group_id) as n from ledger_entries where source_type = 'payment_intent' and source_id = $1",
					[intentId],
				),
				refunds: (
					await kit.pool.query(
						"select amount, currency, status from refunds where payment_intent_id = $1",
						[intentId],
					)
				).rows,
			};
		};

		test("a late success on an expired session is refunded automatically", async () => {
			const { sessionId, intentId } = await seedPaidSession(
				PaymentIntentStatus.FAILED,
			);
			await expire(sessionId);
			await callback(success(intentId));
			expect(await paymentOutcome(sessionId, intentId)).toEqual(refunded);
			await callback(success(intentId, `EVT_replay_${intentId}`));
			await callback(success(intentId));
			expect(await paymentOutcome(sessionId, intentId)).toEqual(refunded);
		});

		test("a success after a decline on an open checkout stays in review through expiry and replay", async () => {
			const { sessionId, intentId } = await seedPaidSession(
				PaymentIntentStatus.FAILED,
			);
			await callback(success(intentId));
			expect(await paymentOutcome(sessionId, intentId)).toEqual({
				...heldForReview,
				session: CheckoutSessionStatus.OPEN,
				intent: PaymentIntentStatus.FAILED,
			});
			await expire(sessionId);
			await callback(success(intentId));
			expect(await paymentOutcome(sessionId, intentId)).toEqual(heldForReview);
		});

		test("20 concurrent duplicate callbacks complete the session once", async () => {
			const { sessionId, intentId } = await seedPaidSession(
				PaymentIntentStatus.PROCESSING,
			);
			await Promise.allSettled(
				Array.from({ length: 20 }, (_, index) =>
					callback(
						success(
							intentId,
							index % 2 ? `EVT_${intentId}` : `EVT_dup_${index}`,
						),
					),
				),
			);
			expect(await sessionStatus(sessionId)).toBe(
				CheckoutSessionStatus.COMPLETE,
			);
			expect(
				await countRows(
					"select count(*) as n from events where type = 'checkout_session.completed' and object_id = $1",
					[sessionId],
				),
			).toBe(1);
			expect(
				await countRows(
					"select count(distinct entry_group_id) as n from ledger_entries where source_id = $1",
					[intentId],
				),
			).toBe(1);
			expect(await refundsFor(intentId)).toBe(0);
		});

		test("seeded expiry and success races preserve one payment receipt and at most one refund", async () => {
			const random = mulberry32(20261011);
			for (let round = 0; round < 25; round += 1) {
				const start =
					random() < 0.5
						? PaymentIntentStatus.PROCESSING
						: PaymentIntentStatus.FAILED;
				const { sessionId, intentId } = await seedPaidSession(start);
				const ops = [
					() =>
						random() < 0.5
							? expire(sessionId).catch((error) => {
									expect(apiErrorOf(error)?.statusCode).toBe(409);
								})
							: sweepExpiredCheckoutSessions(context, dayAfter(), 100),
					() => callback(success(intentId)),
				];
				if (random() < 0.5) ops.reverse();
				await Promise.all(ops.map((op) => op()));
				await callback(success(intentId));

				const expected =
					start === PaymentIntentStatus.PROCESSING
						? [completed]
						: [refunded, heldForReview];
				expect(expected).toContainEqual(
					await paymentOutcome(sessionId, intentId),
				);
			}
		});

		test("the expiry sweep closes due sessions, withdraws unsent payments and waits for in-flight ones", async () => {
			const customer = await seedCustomer();
			const price = await seedPrice();
			for (let index = 0; index < 10; index += 1) {
				await create(bodyFor(customer.id, [price.id]));
			}
			const unsent = [];
			for (let index = 0; index < 10; index += 1) {
				unsent.push(
					await seedPaidSession(PaymentIntentStatus.REQUIRES_CONFIRMATION),
				);
			}
			const failed = [];
			for (let index = 0; index < 5; index += 1) {
				failed.push(await seedPaidSession(PaymentIntentStatus.FAILED));
			}
			const inFlight = [];
			for (let index = 0; index < 5; index += 1) {
				inFlight.push(await seedPaidSession(PaymentIntentStatus.PROCESSING));
			}
			const notDue = await seedPaidSession(
				PaymentIntentStatus.REQUIRES_CONFIRMATION,
			);
			await kit.pool.query(
				"update checkout_sessions set expires_at = now() + interval '48 hours' where id = $1",
				[notDue.sessionId],
			);

			const summary = await sweepExpiredCheckoutSessions(
				context,
				dayAfter(),
				100,
			);
			expect(summary).toEqual({ due: 30, expired: 25, deferred: 5 });
			for (const { sessionId, intentId } of [...unsent, ...failed]) {
				expect(await sessionStatus(sessionId)).toBe(
					CheckoutSessionStatus.EXPIRED,
				);
				expect(await intentStatus(intentId)).toBe(PaymentIntentStatus.CANCELED);
			}
			expect(await sessionStatus(notDue.sessionId)).toBe(
				CheckoutSessionStatus.OPEN,
			);
			expect(await intentStatus(notDue.intentId)).toBe(
				PaymentIntentStatus.REQUIRES_CONFIRMATION,
			);

			for (const { sessionId, intentId } of inFlight) {
				expect(await sessionStatus(sessionId)).toBe(CheckoutSessionStatus.OPEN);
				await callback(success(intentId));
				expect(await sessionStatus(sessionId)).toBe(
					CheckoutSessionStatus.COMPLETE,
				);
				expect(await refundsFor(intentId)).toBe(0);
			}
			expect(
				await sweepExpiredCheckoutSessions(context, dayAfter(), 100),
			).toEqual({ due: 0, expired: 0, deferred: 0 });
		});
	},
);
