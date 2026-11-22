import { randomUUID } from "node:crypto";

import { ApiError, createRefundError, EndpointError } from "@senly/errors";
import {
	Currency,
	PaymentIntentStatus,
	PaymentProviders,
	RefundStatus,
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
import { createRefund, processRefund } from "@/core/api/routes/refunds/index";
import { stripPrefix } from "@/core/db/utils";
import type { ReversalRequest } from "@/core/providers/daraja/types";
import {
	handleRefundInitiation,
	handleRefundResult,
} from "@/core/queue/workers/worker";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import {
	createPassThroughBreakers,
	stubDarajaReversal,
} from "@/test-support/daraja";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const paymentRegistry = createTestPaymentRegistry();

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

type RefundBody = { id: string; amount: number; status: string };

const expectApiError = async (operation: () => Promise<unknown>) => {
	try {
		await operation();
	} catch (error) {
		const cause = error instanceof EndpointError ? error.cause : error;
		expect(cause).toBeInstanceOf(ApiError);
		return cause as ApiError;
	}
	throw new Error("Expected ApiError");
};

describe.skipIf(skip !== null)(
	"refunds (real PostgreSQL)",
	{ timeout: 60_000 },
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;
		const enqueuedJobs: Array<{ name: string; data: unknown }> = [];

		beforeAll(async () => {
			vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "credential");
			kit = await createTestDatabase();
			context = {
				options: {
					version: "2026-08-27",
					redis: { get: async () => null, set: async () => "OK" },
				},
				version: "2026-08-27",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: {
					payment: {
						add: async (name: string, data: unknown) => {
							enqueuedJobs.push({ name, data });
							return { id: name };
						},
					},
				},
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "refunds-test",
				plugins: [],
				pluginEvents: {},
				logger: {
					debug: () => {},
					info: () => {},
					warn: () => {},
					error: () => {},
				},
				paymentRegistry,
			} as unknown as PaymentContext;
		}, 120_000);

		afterAll(async () => {
			vi.unstubAllEnvs();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			enqueuedJobs.length = 0;
		});

		afterEach(() => {
			vi.restoreAllMocks();
			vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "credential");
			vi.stubEnv("DARAJA_INITIATOR_PASSWORD", "");
		});

		const create = async (
			body: Record<string, unknown>,
			key = randomUUID(),
		): Promise<{ status: number; body: RefundBody }> => {
			const response = (await (createRefund(rateLimiters) as DirectEndpoint)({
				body,
				context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
					headers: { "idempotency-key": key },
				}),
				asResponse: true,
			})) as Response;
			return {
				status: response.status,
				body: (await response.json()) as RefundBody,
			};
		};

		const process = async (refundId: string): Promise<RefundBody> => {
			const response = (await (processRefund(rateLimiters) as DirectEndpoint)({
				body: {},
				params: { id: refundId },
				context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
				}),
				asResponse: true,
			})) as Response;
			return (await response.json()) as RefundBody;
		};

		const seedSucceededIntent = async (amount: number) => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `refund-${randomUUID()}@example.com`,
				first_name: "Akinyi",
				phone_number: "+254700000001",
			});
			const intent = await kit.internalAdapter.createPaymentIntent(
				{
					amount,
					currency: Currency.KES,
					phone_number: "+254700000001",
					customer_id: customer.id,
					provider: PaymentProviders.DARAJA,
				},
				{ receivedPayment: true },
			);
			const succeeded =
				await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
					intent.id,
					[PaymentIntentStatus.REQUIRES_CONFIRMATION],
					{
						status: PaymentIntentStatus.SUCCEEDED,
						provider_transaction_id: `MPESA_${randomUUID().slice(0, 8)}`,
						completed_at: new Date(),
					},
				);
			expect(succeeded).toBeTruthy();
			return { customer, intent };
		};

		const insertRefund = async (args: {
			intentId: string;
			customerId: string;
			amount: number;
			status: RefundStatus;
		}): Promise<string> => {
			const id = randomUUID();
			await kit.pool.query(
				`insert into refunds
			   (id, payment_intent_id, customer_id, amount, status, succeeded_at, failed_at, updated_at)
			 values ($1, $2, $3, $4, $5, $6, $7, now())`,
				[
					id,
					stripPrefix(args.intentId),
					stripPrefix(args.customerId),
					args.amount,
					args.status,
					args.status === RefundStatus.SUCCEEDED ? new Date() : null,
					args.status === RefundStatus.FAILED ? new Date() : null,
				],
			);
			return id;
		};

		const consumingSum = async (intentId: string): Promise<number> => {
			const { rows } = await kit.pool.query<{ total: string | null }>(
				`select sum(amount)::text as total from refunds
			 where payment_intent_id = $1 and status in ('SUCCEEDED', 'PENDING', 'PROCESSING')`,
				[stripPrefix(intentId)],
			);
			return Number(rows[0]?.total ?? 0);
		};

		const settleRefund = async (refundId: string, status: RefundStatus) => {
			const moved = await kit.internalAdapter.updateRefundStatusIfCurrent(
				refundId,
				[RefundStatus.PROCESSING],
				status === RefundStatus.SUCCEEDED
					? { status, succeeded_at: new Date() }
					: {
							status,
							failed_at: new Date(),
							last_error: createRefundError(
								PaymentProviders.DARAJA,
								1,
								new Date(),
							),
						},
			);
			expect(moved?.status).toBe(status);
		};

		const stubReverse = () => {
			const reverse = vi.fn(async (_input: ReversalRequest) => ({
				OriginatorConversationID: `oc_${randomUUID()}`,
				ConversationID: `c_${randomUUID()}`,
				ResponseCode: "0",
				ResponseDescription: "Accept the service request successfully.",
			}));
			stubDarajaReversal(paymentRegistry, reverse);
			return reverse;
		};

		const initiate = (refundId: string) =>
			handleRefundInitiation(
				{
					refund_id: refundId,
					provider: PaymentProviders.DARAJA,
					provider_account_id: "600000",
				},
				context,
				kit.internalAdapter,
				kit.adapter,
				"2026-08-27" as never,
				createPassThroughBreakers(),
				{} as never,
			);

		test("retrying a FAILED refund after a replacement refund succeeded is refused", async () => {
			const { intent } = await seedSucceededIntent(1_000);

			const first = await create({
				payment_intent_id: intent.id,
				amount: 1_000,
			});
			expect(first.status).toBe(201);
			await process(first.body.id);
			await settleRefund(first.body.id, RefundStatus.FAILED);

			const replacement = await create({
				payment_intent_id: intent.id,
				amount: 1_000,
			});
			expect(replacement.status).toBe(201);
			await process(replacement.body.id);
			await settleRefund(replacement.body.id, RefundStatus.SUCCEEDED);
			const jobsBeforeRetry = enqueuedJobs.length;

			const error = await expectApiError(() => process(first.body.id));
			expect(error.errorCode).toBe("REFUND_AMOUNT_EXCEEDS_PAYMENT");
			expect(Number(error.statusCode)).toBe(409);

			expect(await consumingSum(intent.id)).toBe(1_000);
			expect(enqueuedJobs.length).toBe(jobsBeforeRetry);
			const retried = await kit.internalAdapter.findRefundById(first.body.id);
			expect(retried?.status).toBe(RefundStatus.FAILED);
		});

		test("a refund with an unreadable send state holds its claim and does not stop a healthy refund from being sent", async () => {
			const { intent, customer } = await seedSucceededIntent(1_000);
			const damaged = await insertRefund({
				intentId: intent.id,
				customerId: customer.id,
				amount: 600,
				status: RefundStatus.FAILED,
			});
			await kit.pool.query(
				`update refunds set provider_metadata = '{"awaiting_receipt": "true"}'::jsonb where id = $1`,
				[damaged],
			);
			const healthy = await insertRefund({
				intentId: intent.id,
				customerId: customer.id,
				amount: 300,
				status: RefundStatus.PROCESSING,
			});
			const reverse = stubReverse();

			await initiate(healthy);

			const sent = await kit.internalAdapter.findRefundById(healthy);
			const held = await kit.internalAdapter.findRefundById(damaged);
			expect({
				reversals: reverse.mock.calls.length,
				healthy: sent?.status,
				reference: Boolean(sent?.provider_reference),
				damaged: held?.status,
				damagedError: held?.last_error ?? null,
			}).toEqual({
				reversals: 1,
				healthy: RefundStatus.PROCESSING,
				reference: true,
				damaged: RefundStatus.FAILED,
				damagedError: null,
			});

			await settleRefund(healthy, RefundStatus.SUCCEEDED);
			const error = await expectApiError(() =>
				create({ payment_intent_id: intent.id, amount: 100 }),
			);
			expect(error.errorCode).toBe("REFUND_REVERSAL_UNCONFIRMED");
			expect(Number(error.statusCode)).toBe(409);
		});

		const deliverLateSuccess = (refundId: string) =>
			handleRefundResult(
				{
					refund_id: refundId,
					provider: PaymentProviders.DARAJA,
					provider_account_id: "600000",
					provider_event_id: `late_${randomUUID()}`,
					provider_event_payload_hash: randomUUID(),
					result_code: 0,
					result_description: "The service request is processed successfully.",
					provider_transaction_id: `RVS_${randomUUID().slice(0, 8)}`,
				},
				context,
				kit.internalAdapter,
				kit.adapter,
				"2026-08-27" as never,
			);

		const reviewEvents = async (refundId: string) => {
			const { rows } = await kit.pool.query<{ type: string; data: unknown }>(
				"select type, data from events where type = 'refund.review_required' and object_id = $1",
				[stripPrefix(refundId)],
			);
			return rows;
		};

		test("a late success above the refundable amount posts, flags the refund and emits an event", async () => {
			const { intent } = await seedSucceededIntent(1_000);
			const first = await create({
				payment_intent_id: intent.id,
				amount: 1_000,
			});
			await process(first.body.id);
			await settleRefund(first.body.id, RefundStatus.FAILED);
			const second = await create({
				payment_intent_id: intent.id,
				amount: 1_000,
			});
			await process(second.body.id);
			await settleRefund(second.body.id, RefundStatus.SUCCEEDED);

			await deliverLateSuccess(first.body.id);

			const settled = await kit.internalAdapter.findRefundById(first.body.id);
			const events = await reviewEvents(first.body.id);
			expect({
				status: settled?.status,
				review: (settled?.provider_metadata as { review?: unknown }).review,
				events: events.map((event) => event.type),
			}).toEqual({
				status: RefundStatus.SUCCEEDED,
				review: expect.objectContaining({
					reason: "late_success_exceeds_refundable",
					refund_amount: 1_000,
					refundable_amount: 0,
				}),
				events: ["refund.review_required"],
			});
			expect(events[0]?.data).toMatchObject({
				review: { reason: "late_success_exceeds_refundable" },
			});
		});

		test("a late success within the refundable amount posts without a flag", async () => {
			const { intent } = await seedSucceededIntent(1_000);
			const first = await create({
				payment_intent_id: intent.id,
				amount: 400,
			});
			await process(first.body.id);
			await settleRefund(first.body.id, RefundStatus.FAILED);
			const second = await create({
				payment_intent_id: intent.id,
				amount: 400,
			});
			await process(second.body.id);
			await settleRefund(second.body.id, RefundStatus.SUCCEEDED);

			await deliverLateSuccess(first.body.id);

			const settled = await kit.internalAdapter.findRefundById(first.body.id);
			expect({
				status: settled?.status,
				review: (settled?.provider_metadata as { review?: unknown }).review,
				events: await reviewEvents(first.body.id),
			}).toEqual({
				status: RefundStatus.SUCCEEDED,
				review: undefined,
				events: [],
			});
		});

		test("retrying a FAILED refund that still fits the balance processes it", async () => {
			const { intent } = await seedSucceededIntent(1_000);
			const first = await create({ payment_intent_id: intent.id, amount: 600 });
			await process(first.body.id);
			await settleRefund(first.body.id, RefundStatus.FAILED);

			const retried = await process(first.body.id);
			expect(retried.status).toBe(RefundStatus.PROCESSING);
		});

		test("the reversal worker refuses a refund that no longer fits the balance", async () => {
			const { intent, customer } = await seedSucceededIntent(1_000);
			await insertRefund({
				intentId: intent.id,
				customerId: customer.id,
				amount: 1_000,
				status: RefundStatus.SUCCEEDED,
			});
			const stale = await insertRefund({
				intentId: intent.id,
				customerId: customer.id,
				amount: 1_000,
				status: RefundStatus.PROCESSING,
			});
			const reverse = stubReverse();

			await initiate(stale);

			expect(reverse).not.toHaveBeenCalled();
			const refund = await kit.internalAdapter.findRefundById(stale);
			expect(refund?.status).toBe(RefundStatus.FAILED);
		});

		test("a refund of an M-PESA payment is refused before any refund row exists when no initiator is configured", async () => {
			vi.stubEnv("DARAJA_INITIATOR_NAME", "");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "");
			vi.stubEnv("DARAJA_INITIATOR_PASSWORD", "");
			const { intent } = await seedSucceededIntent(1_000);

			const error = await expectApiError(() =>
				create({ payment_intent_id: intent.id, amount: 1_000 }),
			);

			expect(error.errorCode).toBe("REFUND_INITIATOR_NOT_CONFIGURED");
			expect(Number(error.statusCode)).toBe(409);
			expect(await consumingSum(intent.id)).toBe(0);
			expect(enqueuedJobs).toEqual([]);
		});

		test("partial refunds that are not whole shillings are rejected", async () => {
			const { intent } = await seedSucceededIntent(1_000);

			const error = await expectApiError(() =>
				create({ payment_intent_id: intent.id, amount: 334 }),
			);
			expect(error.errorCode).toBe("REFUND_AMOUNT_NOT_WHOLE_SHILLINGS");
			expect(Number(error.statusCode)).toBe(400);
			expect(await consumingSum(intent.id)).toBe(0);
		});

		test("a final refund may take a sub-shilling remaining balance", async () => {
			const { intent } = await seedSucceededIntent(1_050);

			const partial = await create({
				payment_intent_id: intent.id,
				amount: 500,
			});
			expect(partial.status).toBe(201);
			await process(partial.body.id);
			await settleRefund(partial.body.id, RefundStatus.SUCCEEDED);

			const remainder = await create({ payment_intent_id: intent.id });
			expect(remainder.status).toBe(201);
			expect(remainder.body.amount).toBe(550);
		});

		test("reversals never send more shillings than were collected", async () => {
			const { intent, customer } = await seedSucceededIntent(1_000);
			for (const amount of [334, 333]) {
				await insertRefund({
					intentId: intent.id,
					customerId: customer.id,
					amount,
					status: RefundStatus.SUCCEEDED,
				});
			}
			const last = await insertRefund({
				intentId: intent.id,
				customerId: customer.id,
				amount: 333,
				status: RefundStatus.PROCESSING,
			});
			const reverse = stubReverse();

			await initiate(last);

			expect(reverse).toHaveBeenCalledTimes(1);
			const sent = reverse.mock.calls[0]![0].amount;
			expect(sent % 100).toBe(0);
			expect(sent).toBe(200);
		});

		test("a sub-shilling final refund reverses the whole shillings the customer paid", async () => {
			const { intent, customer } = await seedSucceededIntent(1_050);
			await insertRefund({
				intentId: intent.id,
				customerId: customer.id,
				amount: 500,
				status: RefundStatus.SUCCEEDED,
			});
			const last = await insertRefund({
				intentId: intent.id,
				customerId: customer.id,
				amount: 550,
				status: RefundStatus.PROCESSING,
			});
			const reverse = stubReverse();

			await initiate(last);

			expect(reverse.mock.calls[0]![0].amount).toBe(600);
		});

		test("replaying a completed full refund with the same idempotency key returns the original refund", async () => {
			const { intent } = await seedSucceededIntent(2_000);
			const key = randomUUID();

			const original = await create({ payment_intent_id: intent.id }, key);
			expect(original.status).toBe(201);

			const replay = await create({ payment_intent_id: intent.id }, key);
			expect(replay.status).toBe(201);
			expect(replay.body.id).toBe(original.body.id);
			expect(await consumingSum(intent.id)).toBe(2_000);
		});

		test("the refundable balance counts every prior refund, past 100", async () => {
			const { intent, customer } = await seedSucceededIntent(10_100);
			for (let index = 0; index < 101; index += 1) {
				await insertRefund({
					intentId: intent.id,
					customerId: customer.id,
					amount: 100,
					status: RefundStatus.SUCCEEDED,
				});
			}

			const error = await expectApiError(() =>
				create({ payment_intent_id: intent.id, amount: 100 }),
			);
			expect(error.errorCode).toBe("REFUND_AMOUNT_EXCEEDS_PAYMENT");
			expect(await consumingSum(intent.id)).toBe(10_100);
		});
	},
);
