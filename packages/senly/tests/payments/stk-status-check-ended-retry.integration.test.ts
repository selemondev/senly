import { setDefaultTimeout } from "bun:test";

import type { PaymentError } from "@senly/errors/types";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import {
	CollectionMethod,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
} from "@senly/shared";
import { Redis } from "ioredis";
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

import { startInvoiceTokenPayment } from "@/core/api/routes/pay/index";
import {
	type PayRouteContext,
	requirePaymentPhoneNumber,
} from "@/core/api/routes/pay/link-payment";
import { stripPrefix } from "@/core/db/utils";
import {
	handlePaymentCallbackDurable,
	handlePaymentStatusPoll,
} from "@/core/queue/workers/payments";
import type { PaymentContext } from "@/core/types/context";
import type {
	InternalQueues,
	PaymentCallbackJobData,
} from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { createTestDarajaAdapter } from "@/test-support/daraja";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

import { seedStkPrompt, seedStkRound } from "../support/stk-prompt-attempts";

const paymentRegistry = createTestPaymentRegistry();

const PHONE = "254712345678";
const CHECKOUT = "ws_CO_ENDED_CHECKS";
const MINUTE = 60_000;

describe.skipIf(integrationUnavailableReason() !== null)(
	"an invoice whose STK status checks have ended (real PostgreSQL + Redis)",
	() => {
		setDefaultTimeout(120_000);
		let kit: TestDatabase;
		let redis: TestRedis;
		let raw: Redis;
		let context: PaymentContext;
		const jobs: Array<{
			name: string;
			data: { type: string; data?: PaymentCallbackJobData };
		}> = [];
		const queues = partialFake<InternalQueues>({
			payment: {
				add: async (
					name: string,
					data: { type: string; data?: PaymentCallbackJobData },
				) => {
					jobs.push({ name, data });
					return { id: `${name}-${jobs.length}` };
				},
				getJob: async () => undefined,
			},
		});

		beforeAll(async () => {
			kit = await createTestDatabase();
			redis = await createTestRedis();
			raw = new Redis({
				host: redis.host,
				port: redis.port,
				lazyConnect: true,
			});
			await raw.connect();
			const redisAdapter = ioRedisAdapter({
				// SAFETY: ioredis client implements the Redis commands used by ioRedisAdapter.
				client: raw as never,
				keyPrefix: `stk-ended-${Date.now()}:`,
			});
			context = partialFake<PaymentContext & { requestId: string }>({
				options: {
					version: DEFAULT_VERSION,
					redis: redisAdapter,
				},
				secret: "stk-ended-test-secret-0123456789abcdef",
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: queues,
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				requestId: "req_stk_ended",
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
					logWarning: () => {},
				},
				paymentRegistry,
			});
		}, 180_000);

		afterAll(async () => {
			raw?.disconnect();
			await redis?.teardown();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			jobs.length = 0;
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		const seedInvoiceWithStuckPrompt = async ({
			errorCode,
			errorAgeMinutes,
			promptAgeMinutes = errorAgeMinutes + 5,
			providerTransactionId = CHECKOUT,
			storedPrompt = true,
			confirmedAgain = false,
		}: {
			errorCode: PaymentError["code"] | null;
			errorAgeMinutes: number;
			promptAgeMinutes?: number;
			providerTransactionId?: string | null;
			storedPrompt?: boolean;
			confirmedAgain?: boolean;
		}) => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `stk-ended-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`,
				first_name: "Achieng",
				phone_number: `+${PHONE}`,
			});
			const invoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
			});
			const invoiceId = stripPrefix(invoice.id);
			await kit.pool.query(
				`update invoices
				   set status = 'OPEN', subtotal = 1000, total = 1000, amount_due = 1000,
				       number = 'INV-ENDED-0001', finalized_at = now(), updated_at = now()
				 where id = $1`,
				[invoiceId],
			);
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 1_000,
				currency: Currency.KES,
				phone_number: `+${PHONE}`,
				customer_id: customer.id,
				provider: "DARAJA",
				invoice_id: invoice.id,
			});
			const intentId = stripPrefix(intent.id);
			const lastError =
				errorCode === null
					? null
					: {
							type: "provider_error" as const,
							code: errorCode,
							message: "M-PESA has not reported a final result.",
							action: "",
							agent: {
								retry: "none" as const,
								needs_customer: false,
								instruction: "",
							},
							url: "",
							provider_code: null,
							timestamp: new Date(
								Date.now() - errorAgeMinutes * MINUTE,
							).toISOString(),
						};
			await kit.pool.query(
				`update payment_intents
				    set status = 'PROCESSING',
				        updated_at = now() - interval '30 minutes'
				  where id = $1`,
				[intentId],
			);
			const sentAt = async (attemptId: string, ageMinutes: number) => {
				await kit.pool.query(
					"update payment_attempts set sent_at = $2 where id = $1",
					[stripPrefix(attemptId), new Date(Date.now() - ageMinutes * MINUTE)],
				);
			};
			if (storedPrompt) {
				const round = await seedStkRound(kit, intentId);
				await seedStkPrompt(kit, intentId, CHECKOUT, { key: round });
				await sentAt(round, promptAgeMinutes);
				await kit.pool.query(
					`update payment_attempts
					   set raw = coalesce(raw, '{}'::jsonb) || $2::jsonb,
					       last_error = $3::jsonb
					 where id = $1`,
					[
						stripPrefix(round),
						JSON.stringify({ merchant_request_id: "mr_ENDED_CHECKS" }),
						lastError === null ? null : JSON.stringify(lastError),
					],
				);
			} else if (providerTransactionId !== null || lastError !== null) {
				const patch: Parameters<
					typeof kit.internalAdapter.updatePaymentIntent
				>[1] = {};
				if (providerTransactionId !== null) {
					patch.provider_transaction_id = providerTransactionId;
				}
				if (lastError !== null) {
					patch.last_error = lastError;
				}
				await kit.internalAdapter.updatePaymentIntent(intentId, patch);
			}
			if (confirmedAgain) {
				await sentAt(await seedStkRound(kit, intentId), 0);
			}
			await kit.pool.query(
				"update invoices set payment_intent_id = $2 where id = $1",
				[invoiceId, intentId],
			);
			return { invoiceId, intentId };
		};

		const payAgain = async (invoiceId: string) => {
			const invoice = await kit.internalAdapter.findInvoiceById(invoiceId);
			await startInvoiceTokenPayment(
				partialFake<PayRouteContext>({ context }),
				invoice!,
				requirePaymentPhoneNumber({ phone_number: PHONE }),
				{ scope: "pay.token.initiate" },
			);
			const after = await kit.internalAdapter.findInvoiceById(invoiceId);
			return stripPrefix(after!.payment_intent_id!);
		};

		test.each([
			{ errorAgeMinutes: 59, replaced: false },
			{ errorAgeMinutes: 60, replaced: true },
		])(
			"a payment_status_unknown error $errorAgeMinutes minutes old: new prompt allowed is $replaced",
			async ({ errorAgeMinutes, replaced }) => {
				const { invoiceId, intentId } = await seedInvoiceWithStuckPrompt({
					errorCode: "payment_status_unknown",
					errorAgeMinutes,
				});

				const current = await payAgain(invoiceId);

				expect(current !== intentId).toBe(replaced);
			},
		);

		test("a provider_unavailable error left by the last status check frees the invoice after an hour", async () => {
			const { invoiceId, intentId } = await seedInvoiceWithStuckPrompt({
				errorCode: "provider_unavailable",
				errorAgeMinutes: 61,
			});

			const current = await payAgain(invoiceId);
			const old = await kit.internalAdapter.findPaymentIntentById(intentId);

			expect({
				replaced: current !== intentId,
				oldStatus: old?.status,
				oldReason: old?.metadata?.cancellation_reason,
			}).toEqual({
				replaced: true,
				oldStatus: PaymentIntentStatus.CANCELED,
				oldReason: "payment_superseded",
			});
		});

		test("a prompt without any status check error stays in flight however old it is", async () => {
			const { invoiceId, intentId } = await seedInvoiceWithStuckPrompt({
				errorCode: null,
				errorAgeMinutes: 0,
			});

			expect(await payAgain(invoiceId)).toBe(intentId);
		});

		test("an error left by an earlier prompt does not end the status checks of a prompt sent after it", async () => {
			const { invoiceId, intentId } = await seedInvoiceWithStuckPrompt({
				errorCode: "payment_status_unknown",
				errorAgeMinutes: 180,
				promptAgeMinutes: 2,
			});

			expect(await payAgain(invoiceId)).toBe(intentId);
		});

		test.each([
			{
				name: "a FAILED intent confirmed again",
				errorCode: "transaction_cancelled",
				providerTransactionId: CHECKOUT,
				storedPrompt: true,
			},
			{
				name: "an intent reverted by payment_initiation_failed and confirmed again",
				errorCode: "payment_initiation_failed",
				providerTransactionId: null,
				storedPrompt: false,
			},
		] as const)(
			"$name keeps its prompt in flight although its error is over an hour old",
			async ({ errorCode, providerTransactionId, storedPrompt }) => {
				const { invoiceId, intentId } = await seedInvoiceWithStuckPrompt({
					errorCode,
					errorAgeMinutes: 180,
					promptAgeMinutes: 240,
					providerTransactionId,
					storedPrompt,
					confirmedAgain: true,
				});

				const current = await payAgain(invoiceId);
				const intent =
					await kit.internalAdapter.findPaymentIntentById(intentId);

				expect({
					current,
					status: intent?.status,
					queued: jobs.length,
				}).toEqual({
					current: intentId,
					status: PaymentIntentStatus.PROCESSING,
					queued: 0,
				});
			},
		);

		test("a late M-PESA success on the superseded prompt still pays the invoice", async () => {
			const { invoiceId, intentId } = await seedInvoiceWithStuckPrompt({
				errorCode: "payment_status_unknown",
				errorAgeMinutes: 90,
			});
			await payAgain(invoiceId);
			await kit.pool.query(
				"update payment_intents set updated_at = now() - interval '20 minutes' where id = $1",
				[intentId],
			);
			jobs.length = 0;
			vi.spyOn(paymentRegistry, "adapter").mockReturnValue(
				createTestDarajaAdapter({
					stkQuery: async ({ checkout_request_id }) => ({
						ResponseCode: "0",
						ResponseDescription: "Accepted",
						MerchantRequestID: "mr_ENDED_CHECKS",
						CheckoutRequestID: checkout_request_id,
						ResultCode: "0",
						ResultDesc: "The service request is processed successfully.",
					}),
				}),
			);

			await handlePaymentStatusPoll(kit.internalAdapter, queues, {
				paymentRegistry,
				staleBefore: new Date(Date.now() - 5 * MINUTE),
				limit: 100,
				onError: () => {},
			});
			const callbacks = jobs.flatMap((job) =>
				job.data.type === "callback" && job.data.data ? [job.data.data] : [],
			);
			for (const callback of callbacks) {
				await handlePaymentCallbackDurable(
					callback,
					context,
					kit.internalAdapter,
					kit.adapter,
					DEFAULT_VERSION,
				);
			}

			const invoice = await kit.internalAdapter.findInvoiceById(invoiceId);
			const settled = await kit.internalAdapter.findPaymentIntentById(intentId);
			expect({
				callbacks: callbacks.map((callback) =>
					stripPrefix(callback.payment_intent_id),
				),
				invoice: invoice?.status,
				intent: settled?.status,
			}).toEqual({
				callbacks: [intentId],
				invoice: InvoiceStatus.PAID,
				intent: PaymentIntentStatus.SUCCEEDED,
			});
		});
	},
);
