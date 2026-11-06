import {
	CheckoutSessionMode,
	CollectionMethod,
	Currency,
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
import { payCheckoutSessionByPublicToken } from "@/core/api/routes/checkout-sessions/index";
import { initiatePaymentByToken } from "@/core/api/routes/pay";
import { stripPrefix } from "@/core/db/utils";
import { createQueues } from "@/core/queue/queues/queue.config";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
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
	{ timeout: 60_000 },
	() => {
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			redis = await createTestRedis();
			vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "600000");
			queues = createQueues({
				connection: redis.connection,
				prefix: `test-pay-recovery-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
			context = {
				options: { version: DEFAULT_VERSION },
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
				requestId: "req_pay_recovery",
				logger: {
					debug: () => {},
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			} as unknown as PaymentContext;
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
				customer_id: customerId,
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
			});
			await kit.pool.query(
				`update invoices
				   set status = 'OPEN', subtotal = $1, total = $1, amount_due = $1,
				       finalized_at = now(), updated_at = now()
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

		const passthrough = createPaymentMiddleware(async () => ({}));
		const rateLimiters = {
			read: passthrough,
			create: passthrough,
			update: passthrough,
			delete: passthrough,
		} as unknown as RateLimiters;
		const routeContext = () =>
			({
				...context,
				secret: "whsec_test",
				options: {
					...context.options,
					redis: {
						consumeAll: async (buckets: unknown[]) =>
							buckets.map(() => ({
								admitted: true,
								count: 0,
								remaining: 1,
								reset: Date.now(),
							})),
					},
				},
			}) as unknown as PaymentContext;
		const callRoute = (endpoint: unknown, input: Record<string, unknown>) =>
			(endpoint as (input: Record<string, unknown>) => Promise<unknown>)({
				context: routeContext(),
				...input,
			}).then(
				(value) => ({ ok: true as const, value }),
				(error: unknown) => ({ ok: false as const, error }),
			);
		const initiationJobsFor = async (intentId: string) =>
			(
				await queues.payment.getJobs([
					"waiting",
					"delayed",
					"prioritized",
					"active",
				])
			).filter(
				(job) =>
					job?.data.type === "payment_initiation" &&
					stripPrefix(job.data.data.payment_intent_id) ===
						stripPrefix(intentId),
			);
		const failNextEnqueue = () =>
			vi
				.spyOn(queues.payment, "add")
				.mockRejectedValueOnce(new Error("Connection is closed."));

		test("a pay-link payment whose enqueue failed queues a prompt when the customer taps Pay again", async () => {
			const customer = await seedCustomer();
			const invoice = await seedOpenInvoice(customer.id, 1_000);
			await kit.pool.query(
				"update invoices set payment_token = 'paytok_recovery' where id = $1",
				[invoice.id],
			);
			const pay = () =>
				callRoute(initiatePaymentByToken(rateLimiters), {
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
				intents: [PaymentIntentStatus.FAILED, PaymentIntentStatus.PROCESSING],
				queuedPrompts: 1,
			});
		});

		test("a checkout payment whose enqueue failed queues a prompt when the customer taps Pay again", async () => {
			const { session } = await seedCheckoutSession(1_000);
			const token = session.public_token!;
			const pay = () =>
				callRoute(payCheckoutSessionByPublicToken(rateLimiters), {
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
				intents: [PaymentIntentStatus.FAILED, PaymentIntentStatus.PROCESSING],
				queuedPrompts: 1,
			});
		});
	},
);
