import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { CollectionMethod, Currency } from "@senly/shared";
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
	setDefaultTimeout,
} from "vitest";

import { startInvoiceTokenPayment } from "@/core/api/routes/pay/index";
import { requirePaymentPhoneNumber } from "@/core/api/routes/pay/link-payment";
import { stripPrefix } from "@/core/db/utils";
import { DARAJA_PROVIDER_ID } from "@/core/providers/daraja";
import {
	handlePaymentStatusCheck,
	handlePaymentStatusPoll,
} from "@/core/queue/workers/payments";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	createDarajaBreakers,
	testDarajaAdapterFor,
} from "@/test-support/daraja";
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
const CHECKOUT = "ws_CO_PENDING_24H";

describe.skipIf(integrationUnavailableReason() !== null)(
	"an STK payment Daraja keeps reporting as pending (real PostgreSQL + Redis)",
	() => {
		setDefaultTimeout(120_000);
		let kit: TestDatabase;
		let redis: TestRedis;
		let raw: Redis;
		let context: PaymentContext;
		const jobs: Array<{ name: string; data: { type: string } }> = [];
		const queues = {
			payment: {
				add: async (name: string, data: { type: string }) => {
					jobs.push({ name, data });
					return { id: `${name}-${jobs.length}` };
				},
				getJob: async () => null,
			},
		} as unknown as InternalQueues;

		beforeAll(async () => {
			kit = await createTestDatabase();
			redis = await createTestRedis();
			raw = new Redis({
				host: redis.host,
				port: redis.port,
				lazyConnect: true,
			});
			await raw.connect();
			// SAFETY: the pay route, status check and poll read only these context fields.
			context = {
				options: {
					version: DEFAULT_VERSION,
					redis: ioRedisAdapter({
						client: raw as never,
						keyPrefix: `stk-pending-${Date.now()}:`,
					}),
				},
				secret: "stk-pending-test-secret-0123456789abcdef",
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
				requestId: "req_stk_pending",
				logger: {
					debug: () => {},
					info: () => {},
					warn: () => {},
					error: () => {},
					logWarning: () => {},
				},
				paymentRegistry,
			} as unknown as PaymentContext;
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
			vi.useRealTimers();
			vi.restoreAllMocks();
		});

		const seedInvoiceWithPendingStk = async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `stk-pending-${Date.now()}@example.com`,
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
				       number = 'INV-PEND-0001', finalized_at = now(), updated_at = now()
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
			await kit.pool.query(
				`update payment_intents
				   set status = 'PROCESSING', updated_at = now()
				 where id = $1`,
				[intentId],
			);
			const round = await seedStkRound(kit, intentId);
			await seedStkPrompt(kit, intentId, CHECKOUT, { key: round });
			await kit.pool.query(
				`update payment_attempts set raw = coalesce(raw, '{}'::jsonb) || $2::jsonb where id = $1`,
				[
					stripPrefix(round),
					JSON.stringify({ merchant_request_id: "mr_PENDING_24H" }),
				],
			);
			await kit.pool.query(
				"update payment_attempts set sent_at = now() where id = $1",
				[stripPrefix(round)],
			);
			await kit.pool.query(
				"update invoices set payment_intent_id = $2 where id = $1",
				[invoiceId, intentId],
			);
			return { invoiceId, intentId, round };
		};

		test("a customer can start a new M-PESA prompt on an invoice whose STK payment Daraja has reported pending for 24 hours", async () => {
			const { invoiceId, intentId, round } = await seedInvoiceWithPendingStk();
			vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
			const pending = {
				ResponseCode: "0",
				ResponseDescription:
					"The service request has been accepted successfully",
				MerchantRequestID: "mr_PENDING_24H",
				CheckoutRequestID: CHECKOUT,
				ResultCode: "1001",
				ResultDesc:
					"A transaction is already in process for the current subscriber",
			};

			for (const [attempt, delay] of [
				[1, 30_000],
				[2, 60_000],
				[3, 120_000],
			] as const) {
				vi.advanceTimersByTime(delay);
				await handlePaymentStatusCheck(
					{
						payment_intent_id: intentId,
						provider: "DARAJA",
						provider_account_id: "600000",
						provider_transaction_id: CHECKOUT,
						attempt,
						initiation_attempt: round,
						max_attempts: 3,
					},
					context,
					kit.internalAdapter,
					queues,
					createDarajaBreakers(),
					testDarajaAdapterFor({ stkQuery: async () => pending } as never),
				);
			}

			// SAFETY: the poll reads only id and gaps.unreceiptedQuery from the M-PESA adapter.
			vi.spyOn(paymentRegistry, "adapter").mockReturnValue({
				id: DARAJA_PROVIDER_ID,
				gaps: { unreceiptedQuery: async () => pending },
			} as never);
			let polls = 0;
			for (
				let elapsed = 0;
				elapsed < 24 * 60 * 60_000;
				elapsed += 30 * 60_000
			) {
				vi.advanceTimersByTime(30 * 60_000);
				const outcome = await handlePaymentStatusPoll(
					kit.internalAdapter,
					queues,
					{
						paymentRegistry,
						staleBefore: new Date(Date.now() - 5 * 60_000),
						limit: 100,
						onError: () => {},
					},
				);
				polls += outcome.polled;
			}
			vi.restoreAllMocks();

			const stuck = await kit.internalAdapter.findPaymentIntentById(intentId);
			const invoice = await kit.internalAdapter.findInvoiceById(invoiceId);
			await startInvoiceTokenPayment(
				{ context } as never,
				invoice!,
				requirePaymentPhoneNumber({ phone_number: PHONE }),
				{ scope: "pay.token.initiate" },
			);
			const after = await kit.internalAdapter.findInvoiceById(invoiceId);

			expect(
				stripPrefix(after!.payment_intent_id!),
				`after ${polls} polls the old intent is ${stuck?.status} (${JSON.stringify(stuck?.latest_attempt?.last_error)})`,
			).not.toBe(intentId);
		});
	},
);
