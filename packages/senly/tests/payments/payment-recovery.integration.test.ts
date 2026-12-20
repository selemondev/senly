import { setDefaultTimeout } from "bun:test";

import {
	CheckoutSessionMode,
	CheckoutSessionStatus,
	CollectionMethod,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
	Price,
	Product,
} from "@senly/shared";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import type { RateLimitResult } from "@/core/api/middlewares/rate-limit";
import { payCheckoutSessionByPublicToken } from "@/core/api/routes/checkout-sessions/index";
import { initiatePaymentByToken } from "@/core/api/routes/pay";
import {
	confirmPaymentIntent,
	updatePaymentIntent,
} from "@/core/api/routes/payment-intents/index";
import { stripPrefix } from "@/core/db/utils";
import { processStkCallback } from "@/core/providers/daraja/process";
import { createQueues } from "@/core/queue/queues/queue.config";
import {
	handlePaymentCallbackDurable,
	handlePaymentInitiation,
	handlePaymentStatusCheck,
} from "@/core/queue/workers/payments";
import {
	discountCreateRequestSchema,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type {
	InternalQueues,
	PaymentStatusCheckJobData,
} from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	createPassThroughBreakers,
	testDarajaAdapterFor,
} from "@/test-support/daraja";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import type {
	DirectEndpoint,
	DirectEndpointInput,
} from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)(
	"payment recovery on the pay routes (real PostgreSQL + Redis)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			redis = await createTestRedis();
			stubDarajaCollectEnv();
			queues = createQueues({
				connection: redis.connection,
				prefix: `test-pay-recovery-${Math.trunc(process.hrtime()[1]).toString(36)}`,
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
				paymentRegistry: createTestPaymentRegistry(),
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				requestId: "req_pay_recovery",
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			});
		}, 120_000);

		afterAll(async () => {
			vi.unstubAllEnvs();
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await redis?.teardown();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			await Promise.all(
				Object.values(queues).map((queue) => queue.obliterate({ force: true })),
			);
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		let seq = 0;
		const seedCustomer = async () => {
			seq += 1;
			return kit.internalAdapter.createCustomer({
				email: `pay-recovery-${Date.now()}-${seq}@example.com`,
				first_name: "Wanjiru",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
		};

		const seedOpenInvoice = async (customerId: string, total: number) => {
			const invoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customerId,
				collection_method: CollectionMethod.SEND_INVOICE,
			});
			await kit.pool.query(
				`update invoices
				   set status = 'OPEN', subtotal = $1, total = $1, amount_due = $1,
				       finalized_at = now(), updated_at = now(),
				       number = 'INV-' || upper(right(replace(id::text, '-', ''), 12))
				 where id = $2`,
				[total, stripPrefix(invoice.id)],
			);
			const { rows } = await kit.pool.query<{ number: string }>(
				"select number from invoices where id = $1",
				[stripPrefix(invoice.id)],
			);
			return { id: stripPrefix(invoice.id), number: rows[0]!.number };
		};

		const seedCheckoutSession = async (unitAmount: number) => {
			const customer = await seedCustomer();
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Pack ${Date.now()}-${seq}`,
					type: Product.SERVICE,
				}),
			);
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: unitAmount,
					currency: Currency.KES,
					type: Price.ONE_TIME,
				}),
			);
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
			return { customer, session };
		};

		const passthrough = createPaymentMiddleware(
			async (): Promise<RateLimitResult> => ({}),
		);
		const rateLimiters: RateLimiters = {
			read: passthrough,
			create: passthrough,
			update: passthrough,
			delete: passthrough,
			validate: passthrough,
		};
		const routeContext = (): PaymentContext => ({
			...context,
			secret: "whsec_test",
			options: {
				...context.options,
				redis: partialFake<NonNullable<PaymentContext["options"]["redis"]>>({
					consumeAll: async (buckets) =>
						buckets.map(() => ({
							admitted: true,
							count: 0,
							remaining: 1,
							reset: Date.now(),
						})),
				}),
			},
		});
		const callRoute = async (
			endpoint: DirectEndpoint,
			input: DirectEndpointInput,
		) => {
			try {
				const value = await endpoint({
					context: routeContext(),
					...input,
				});
				return { ok: true as const, value };
			} catch (error) {
				return { ok: false as const, error };
			}
		};
		const initiationJobsFor = async (intentId: string) => {
			const attempts =
				await kit.internalAdapter.listPaymentAttemptsForIntent(intentId);
			const attemptIds = new Set(attempts.map((a) => stripPrefix(a.id)));
			return (
				await queues.payment.getJobs([
					"waiting",
					"delayed",
					"prioritized",
					"active",
				])
			).filter(
				(job) =>
					(job?.data.type === "attempt_send" &&
						attemptIds.has(stripPrefix(job.data.data.attempt_id))) ||
					(job?.data.type === "payment_initiation" &&
						stripPrefix(job.data.data.payment_intent_id) ===
							stripPrefix(intentId)),
			);
		};
		const failNextEnqueue = () =>
			vi
				.spyOn(queues.payment, "add")
				.mockRejectedValueOnce(new Error("Connection is closed."));
		const capturedMinor = async () => {
			const { rows } = await kit.pool.query<{ total: string | null }>(
				`select sum(amount)::text as total from ledger_entries
				  where source_type = 'payment_intent' and account = 'PROVIDER_CLEARING' and direction = 'DEBIT'`,
			);
			return Number(rows[0]?.total ?? 0);
		};

		test("a pay-link payment whose enqueue failed queues a prompt when the customer taps Pay again", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 1_000);
			await kit.pool.query(
				"update invoices set payment_token = 'paytok_recovery' where id = $1",
				[invoice.id],
			);
			// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
			const payRoute = initiatePaymentByToken(rateLimiters) as DirectEndpoint;
			const pay = () =>
				callRoute(payRoute, {
					method: "POST",
					params: { token: "paytok_recovery" },
					body: { phone_number: "0712345678" },
					request: new Request(
						"https://merchant.example.com/pay/paytok_recovery",
						{ method: "POST" },
					),
				});

			failNextEnqueue();
			const first = await pay();
			const second = await pay();
			const { rows } = await kit.pool.query<{ id: string; status: string }>(
				"select id, status from payment_intents where invoice_id = $1 order by created_at",
				[invoice.id],
			);
			const intentId = rows.at(-1)!.id;

			expect({
				firstOk: first.ok,
				secondOk: second.ok,
				intents: rows.map((row) => row.status),
				queuedPrompts: (await initiationJobsFor(intentId)).length,
			}).toEqual({
				firstOk: false,
				secondOk: true,
				intents: [PaymentIntentStatus.CANCELED, PaymentIntentStatus.PROCESSING],
				queuedPrompts: 1,
			});
		});

		test("a checkout payment whose enqueue failed queues a prompt when the customer taps Pay again", async () => {
			const { session } = await seedCheckoutSession(1_000);
			const token = session.public_token!;
			// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
			const payRoute = payCheckoutSessionByPublicToken(
				rateLimiters,
			) as DirectEndpoint;
			const pay = () =>
				callRoute(payRoute, {
					method: "POST",
					params: { token },
					body: { phone_number: "0712345678" },
					request: new Request(
						`https://merchant.example.com/checkout/sessions/public/${token}/pay`,
						{ method: "POST" },
					),
				});

			failNextEnqueue();
			const first = await pay();
			const second = await pay();
			const current = await kit.internalAdapter.findCheckoutSessionById(
				stripPrefix(session.id),
			);
			const intentId = current!.payment_intent_id!;
			const { rows } = await kit.pool.query<{ status: string }>(
				"select status from payment_intents where metadata->>'checkout_session_id' = $1 order by created_at",
				[session.id],
			);

			expect({
				firstOk: first.ok,
				secondOk: second.ok,
				intents: rows.map((row) => row.status),
				queuedPrompts: (await initiationJobsFor(intentId)).length,
			}).toEqual({
				firstOk: false,
				secondOk: true,
				intents: [PaymentIntentStatus.CANCELED, PaymentIntentStatus.PROCESSING],
				queuedPrompts: 1,
			});
		});

		test("the captured amount equals the amount the customer was prompted for and paid", async () => {
			const customer = await seedCustomer();
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 1_000,
				currency: Currency.KES,
				phone_number: "+254712345678",
				customer_id: customer.id,
				provider: "DARAJA",
			});
			// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
			const confirmRoute = confirmPaymentIntent(rateLimiters) as DirectEndpoint;
			const confirm = (key: string) =>
				callRoute(confirmRoute, {
					params: { id: intent.id },
					query: {},
					body: {},
					headers: { "idempotency-key": key },
				});
			const realAdd = queues.payment.add.bind(queues.payment);
			vi.spyOn(queues.payment, "add").mockImplementationOnce(
				async (...args: Parameters<typeof realAdd>) => {
					await realAdd(...args);
					throw new Error("Command timed out");
				},
			);

			const firstConfirm = await confirm("confirm-1");
			// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
			const updateRoute = updatePaymentIntent(rateLimiters) as DirectEndpoint;
			const edit = await callRoute(updateRoute, {
				params: { id: intent.id },
				body: { amount: 1_500 },
			});
			const secondConfirm = await confirm("confirm-2");

			const breakers = createPassThroughBreakers();
			const pushed: number[] = [];
			const daraja = testDarajaAdapterFor({
				stkPush: async ({ amount }: { amount: number }) => {
					pushed.push(amount);
					return {
						MerchantRequestID: `mr_${pushed.length}`,
						CheckoutRequestID: `ws_CO_${pushed.length}`,
						ResponseCode: "0",
						ResponseDescription: "Accepted",
						CustomerMessage: "Accepted",
					};
				},
				stkQuery: async ({
					checkout_request_id,
				}: {
					checkout_request_id: string;
				}) => ({
					ResponseCode: "0",
					ResponseDescription: "accepted",
					MerchantRequestID: checkout_request_id.replace("ws_CO_", "mr_"),
					CheckoutRequestID: checkout_request_id,
					ResultCode: "0",
					ResultDesc: "The service request is processed successfully.",
				}),
			});
			const jobs = async (type: string) =>
				(await queues.payment.getJobs(["waiting", "delayed", "prioritized"]))
					.filter((job) => job?.data.type === type)
					.sort((a, b) => a!.timestamp - b!.timestamp);
			const drainCallbacks = async () => {
				for (const job of await jobs("callback")) {
					await job!.remove();
					await handlePaymentCallbackDurable(
						job!.data.data,
						context,
						kit.internalAdapter,
						kit.adapter,
						DEFAULT_VERSION,
						{ queues, breakers, darajaAdapterFor: daraja },
					);
				}
			};

			for (const job of await jobs("attempt_send")) {
				const attempt = await kit.internalAdapter.findPaymentAttempt(
					job!.data.data.attempt_id,
				);
				if (!attempt) continue;
				const pi = await kit.internalAdapter.findPaymentIntentById(
					attempt.payment_intent_id,
				);
				if (!pi) continue;
				await handlePaymentInitiation(
					{
						payment_intent_id: pi.id,
						provider: attempt.provider,
						provider_account_id: attempt.account,
						amount: attempt.amount,
						currency: pi.currency,
						initiation_attempt: attempt.id,
					},
					context,
					kit.internalAdapter,
					queues,
					breakers,
					daraja,
				);
			}
			for (const [index, amount] of pushed.entries()) {
				await processStkCallback(context, {
					Body: {
						stkCallback: {
							MerchantRequestID: `mr_${index + 1}`,
							CheckoutRequestID: `ws_CO_${index + 1}`,
							ResultCode: 0,
							ResultDesc: "The service request is processed successfully.",
							CallbackMetadata: {
								Item: [
									{ Name: "Amount", Value: amount / 100 },
									{ Name: "MpesaReceiptNumber", Value: `TKPAY10AB${index}` },
									{ Name: "TransactionDate", Value: 20261105120000 },
									{ Name: "PhoneNumber", Value: 254712345678 },
								],
							},
						},
					},
				});
			}
			await drainCallbacks();
			for (const job of await jobs("status_check")) {
				// SAFETY: jobs("status_check") only returns status_check jobs whose payload is PaymentStatusCheckJobData.
				const statusCheckData = job!.data.data as PaymentStatusCheckJobData;
				await handlePaymentStatusCheck(
					statusCheckData,
					context,
					kit.internalAdapter,
					queues,
					breakers,
					daraja,
				);
			}
			await drainCallbacks();

			expect({
				firstConfirmOk: firstConfirm.ok,
				editOk: edit.ok,
				secondConfirmOk: secondConfirm.ok,
				pushed,
				status: (await kit.internalAdapter.findPaymentIntentById(intent.id))
					?.status,
				captured: await capturedMinor(),
			}).toEqual({
				firstConfirmOk: false,
				editOk: true,
				secondConfirmOk: true,
				pushed: [1_500],
				status: PaymentIntentStatus.SUCCEEDED,
				captured: 1_500,
			});
		});

		test("a late success on a superseded checkout payment is refunded", async () => {
			const { customer, session } = await seedCheckoutSession(1_000);
			const sessionId = stripPrefix(session.id);
			const intentIds: string[] = [];
			for (let i = 0; i < 2; i += 1) {
				const intent = await kit.internalAdapter.createPaymentIntent({
					amount: 1_000,
					currency: Currency.KES,
					phone_number: customer.phone_number ?? "+254700000000",
					customer_id: stripPrefix(customer.id),
					provider: "DARAJA",
					metadata: { checkout_session_id: session.id },
				});
				intentIds.push(stripPrefix(intent.id));
			}
			const [first, second] = intentIds;
			if (!first || !second) {
				throw new Error("Expected two payment intents");
			}
			await kit.internalAdapter.linkCheckoutSessionPaymentIntent(
				sessionId,
				null,
				[],
				first,
				{ payment_intent_id: first, net_amount: 0, tax_amount: 0 },
			);
			await kit.pool.query(
				"update payment_intents set status = 'FAILED' where id = $1",
				[first],
			);
			await kit.internalAdapter.updatePaymentIntent(first, {
				provider_transaction_id: `ws_CO_${first}`,
			});
			expect(
				await kit.internalAdapter.linkCheckoutSessionPaymentIntent(
					sessionId,
					first,
					[],
					second,
					{ payment_intent_id: second, net_amount: 0, tax_amount: 0 },
				),
			).toBeTruthy();
			expect(
				(await kit.internalAdapter.findCheckoutSessionById(sessionId))
					?.metadata,
			).toEqual(session.metadata);
			await kit.pool.query(
				"update payment_intents set status = 'PROCESSING' where id = $1",
				[second],
			);
			await kit.internalAdapter.updatePaymentIntent(second, {
				provider_transaction_id: `ws_CO_${second}`,
			});

			for (const intentId of [second, first, first]) {
				await handlePaymentCallbackDurable(
					{
						provider: "DARAJA",
						provider_account_id: "default",
						payment_intent_id: intentId,
						provider_transaction_id: `ws_CO_${intentId}`,
						provider_event_id: `EVT_${intentId}`,
						provider_event_payload_hash: `hash_${intentId}`,
						result_code: 0,
						result_description:
							"The service request is processed successfully.",
						amount: 1_000,
					},
					context,
					kit.internalAdapter,
					kit.adapter,
					DEFAULT_VERSION,
				);
			}

			const { rows: refunds } = await kit.pool.query<{
				payment_intent_id: string;
				reason: string;
			}>("select payment_intent_id, reason from refunds");
			expect({
				session: (await kit.internalAdapter.findCheckoutSessionById(sessionId))
					?.status,
				first: (await kit.internalAdapter.findPaymentIntentById(first))?.status,
				second: (await kit.internalAdapter.findPaymentIntentById(second))
					?.status,
				captured: await capturedMinor(),
				refunds,
			}).toEqual({
				session: CheckoutSessionStatus.COMPLETE,
				first: PaymentIntentStatus.SUCCEEDED,
				second: PaymentIntentStatus.SUCCEEDED,
				captured: 2_000,
				refunds: [{ payment_intent_id: first, reason: "DUPLICATE" }],
			});
		});

		test("a checkout payment does not start when a promotion code was applied after the session was read", async () => {
			const { customer, session } = await seedCheckoutSession(1_000);
			const discount = await kit.internalAdapter.createDiscount(
				discountCreateRequestSchema.parse({
					code: `LATE${Date.now()}`,
					percent_off: 50,
					minimum_amount: 0,
					maximum_discount_amount: 0,
					max_uses_per_customer: 10,
				}),
			);
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 1_000,
				currency: Currency.KES,
				phone_number: customer.phone_number ?? "+254700000000",
				customer_id: stripPrefix(customer.id),
				provider: "DARAJA",
				metadata: { checkout_session_id: session.id },
			});
			await kit.pool.query(
				"update checkout_sessions set discount_id = $2 where id = $1",
				[stripPrefix(session.id), stripPrefix(discount.id)],
			);

			const linked = await kit.internalAdapter.linkCheckoutSessionPaymentIntent(
				stripPrefix(session.id),
				null,
				session.discount_id ? [session.discount_id] : [],
				intent.id,
				{ payment_intent_id: intent.id, net_amount: 0, tax_amount: 0 },
			);
			const current = await kit.internalAdapter.findCheckoutSessionById(
				session.id,
			);

			expect(linked).toBeNull();
			expect(current?.payment_intent_id).toBeNull();
			expect(current?.discount_id).toBe(discount.id);
		});

		const settleSuccess = async (intentId: string) => {
			try {
				await handlePaymentCallbackDurable(
					{
						provider: "DARAJA",
						provider_account_id: "default",
						payment_intent_id: intentId,
						provider_transaction_id: `ws_CO_${intentId}`,
						provider_event_id: `EVT_${intentId}`,
						provider_event_payload_hash: `hash_${intentId}`,
						result_code: 0,
						result_description:
							"The service request is processed successfully.",
						amount: 1_000,
					},
					context,
					kit.internalAdapter,
					kit.adapter,
					DEFAULT_VERSION,
				);
				return "resolved";
			} catch (error) {
				return error instanceof Error ? error.message.slice(0, 40) : "rejected";
			}
		};

		const processingIntent = async (
			customer: { id: string; phone_number?: string | null },
			fields: { invoice_id?: string; metadata: Record<string, string> },
		) => {
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 1_000,
				currency: Currency.KES,
				phone_number: customer.phone_number ?? "+254700000000",
				customer_id: stripPrefix(customer.id),
				provider: "DARAJA",
				...fields,
			});
			const id = stripPrefix(intent.id);
			await kit.pool.query(
				"update payment_intents set status = 'PROCESSING' where id = $1",
				[id],
			);
			await kit.internalAdapter.updatePaymentIntent(id, {
				provider_transaction_id: `ws_CO_${id}`,
			});
			return id;
		};

		test("an invoice payment whose metadata names a checkout session pays the invoice and is not refunded", async () => {
			const { customer, session } = await seedCheckoutSession(1_000);
			const invoice = await seedOpenInvoice(customer.id, 1_000);
			const intentId = await processingIntent(customer, {
				invoice_id: invoice.id,
				metadata: { checkout_session_id: session.id },
			});

			const settled = await settleSuccess(intentId);

			const { rows: refunds } = await kit.pool.query(
				"select payment_intent_id from refunds",
			);
			const paid = await kit.internalAdapter.findInvoiceById(invoice.id);
			expect({
				settled,
				invoice: paid?.status,
				amountPaid: paid?.amount_paid,
				refunds,
			}).toEqual({
				settled: "resolved",
				invoice: InvoiceStatus.PAID,
				amountPaid: 1_000,
				refunds: [],
			});
		});

		test("a payment whose metadata names its own order id as the checkout session settles once without a refund", async () => {
			const customer = await seedCustomer();
			const intentId = await processingIntent(customer, {
				metadata: { checkout_session_id: "ord_8842" },
			});

			const deliveries = [
				await settleSuccess(intentId),
				await settleSuccess(intentId),
			];

			const { rows: refunds } = await kit.pool.query(
				"select payment_intent_id from refunds",
			);
			expect({
				deliveries,
				status: (await kit.internalAdapter.findPaymentIntentById(intentId))
					?.status,
				refunds,
			}).toEqual({
				deliveries: ["resolved", "resolved"],
				status: PaymentIntentStatus.SUCCEEDED,
				refunds: [],
			});
		});
	},
);
