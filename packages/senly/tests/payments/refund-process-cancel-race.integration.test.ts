import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import { Currency, PaymentIntentStatus, RefundStatus } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	cancelRefund,
	createRefund,
	processRefund,
} from "@/core/api/routes/refunds/index";
import { stripPrefix } from "@/core/db/utils";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import { paymentCapturedPosting } from "@/core/ledger/postings";
import type { DarajaClient } from "@/core/providers/daraja/types";
import { handleRefundInitiation } from "@/core/queue/workers/refunds";
import type {
	PaymentContext,
	PaymentRequestContext,
} from "@/core/types/context";
import type { PaymentJobData } from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import {
	createDarajaRegistry,
	createPassThroughBreakers,
	createTestDarajaAdapter,
	testDarajaAdapterFor,
} from "@/test-support/daraja";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { KES_MPESA } from "@/test-support/ledger-network";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { JsonObject } from "@/test-support/test-clock-harness";

const skip = integrationUnavailableReason();
const VERSION = "2026-11-26" as const;
const REFUND_AMOUNT = 100_000;
const RUNS = 20;
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

type RefundEndpoint =
	| ReturnType<typeof createRefund>
	| ReturnType<typeof processRefund>
	| ReturnType<typeof cancelRefund>;

type Outcome = { status: number; code: string | null; refundId: string | null };

type ReversalRequest = Parameters<DarajaClient["reversalRequest"]>[0];

type QueuedJob = { data: PaymentJobData };

const settle = async (operation: () => Promise<Response>): Promise<Outcome> => {
	try {
		const response = await operation();
		// SAFETY: successful refund routes return a JSON object with an id field.
		const body = (await response.json()) as { id: string };
		return { status: response.status, code: null, refundId: body.id };
	} catch (error) {
		const cause = error instanceof EndpointError ? error.cause : error;
		if (cause instanceof ApiError) {
			return {
				status: Number(cause.statusCode),
				code: cause.errorCode,
				refundId: null,
			};
		}
		return { status: 500, code: String(cause), refundId: null };
	}
};

describe.skipIf(skip !== null)(
	"process and cancel of one pending refund sent together (real PostgreSQL)",
	() => {
		setDefaultTimeout(180_000);
		let kit: TestDatabase;
		let context: PaymentContext;
		const jobs: QueuedJob[] = [];
		const reversalRequests: ReversalRequest[] = [];

		beforeAll(async () => {
			stubDarajaCollectEnv();
			vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "credential");
			kit = await createTestDatabase();
			const fakeDaraja: Partial<DarajaClient> = {
				reversalRequest: async (request: ReversalRequest) => {
					reversalRequests.push(request);
					const originator = `oc_${randomUUID()}`;
					return {
						ResponseCode: "0",
						ResponseDescription: "Accept the service request successfully.",
						OriginatorConversationID: originator,
						ConversationID: `AG_${originator}`,
					};
				},
			};
			context = partialFake<PaymentRequestContext>({
				options: {
					version: VERSION,
					redis: { get: async () => null, set: async () => {} },
				},
				version: VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: {
					payment: {
						add: async (name: string, data: PaymentJobData) => {
							jobs.push({ data });
							return { id: name };
						},
					},
				},
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "refund-process-cancel-race",
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
				paymentRegistry: createDarajaRegistry(
					createTestDarajaAdapter(fakeDaraja),
				),
			});
		}, 180_000);

		afterAll(async () => {
			vi.unstubAllEnvs();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			jobs.length = 0;
			reversalRequests.length = 0;
		}, 120_000);

		const request = (method: string) =>
			new Request("https://merchant.example.com", {
				method,
				headers: { "idempotency-key": randomUUID() },
			});

		const callRefund = (
			endpoint: RefundEndpoint,
			input: { body: JsonObject; params?: { id: string } },
		) =>
			settle(async () => {
				// SAFETY: better-call endpoints accept direct-call input objects in integration tests.
				const direct = endpoint as DirectEndpoint;
				// SAFETY: `asResponse: true` makes better-call resolve with a Response.
				return (await direct({
					...input,
					context,
					request: request("POST"),
					asResponse: true,
				})) as Response;
			});

		const create = (body: JsonObject) =>
			callRefund(createRefund(rateLimiters), { body });

		const processRequest = (refundId: string) =>
			callRefund(processRefund(rateLimiters), {
				body: {},
				params: { id: refundId },
			});

		const cancelRequest = (refundId: string) =>
			callRefund(cancelRefund(rateLimiters), {
				body: {},
				params: { id: refundId },
			});

		let seededCustomers = 0;
		const seedPendingRefund = async () => {
			seededCustomers += 1;
			const phone = `+2547000${String(seededCustomers).padStart(5, "0")}`;
			const customer = await kit.internalAdapter.createCustomer({
				email: `refund-race-${randomUUID()}@example.com`,
				first_name: "Wanjiru",
				phone_number: phone,
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: REFUND_AMOUNT,
				currency: Currency.KES,
				phone_number: phone,
				customer_id: customer.id,
				provider: "DARAJA",
			});
			const providerTransactionId = `MPESA_${randomUUID().slice(0, 8)}`;
			await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{
					status: PaymentIntentStatus.SUCCEEDED,
					provider_transaction_id: providerTransactionId,
					completed_at: new Date(),
				},
			);
			await postLedgerGroup(
				kit.adapter,
				paymentCapturedPosting({
					...KES_MPESA,
					amount: REFUND_AMOUNT,
					sourceId: stripPrefix(intent.id),
				}),
			);
			const refund = await create({
				payment_intent_id: intent.id,
				amount: REFUND_AMOUNT,
			});
			expect({ status: refund.status, code: refund.code }).toEqual({
				status: 201,
				code: null,
			});
			const refundId = refund.refundId!;
			expect((await kit.internalAdapter.findRefundById(refundId))?.status).toBe(
				RefundStatus.PENDING,
			);
			return { intentId: intent.id, refundId, providerTransactionId };
		};

		const runQueuedReversals = async () => {
			const queued = jobs.splice(0);
			for (const job of queued) {
				if (
					job.data.type !== "refund_send" &&
					job.data.type !== "refund_initiation"
				) {
					continue;
				}
				const refundData =
					job.data.type === "refund_send"
						? {
								refund_id: job.data.data.refund_id,
								provider: "DARAJA" as const,
								provider_account_id: "default",
							}
						: job.data.data;
				await handleRefundInitiation(
					refundData,
					context,
					kit.internalAdapter,
					kit.adapter,
					VERSION,
					createPassThroughBreakers(),
					testDarajaAdapterFor({}),
				);
			}
			return queued.length;
		};

		// Postgres emits no event when a request starts waiting on a row lock, so this polls pg_stat_activity.
		const waitUntilBlocked = async (count: number) => {
			const deadline = Date.now() + 10_000;
			for (;;) {
				const { rows } = await kit.pool.query<{ blocked: number }>(
					`select count(*)::int as blocked
					   from pg_stat_activity
					  where datname = current_database() and wait_event_type = 'Lock'`,
				);
				if (rows[0]!.blocked >= count) return;
				if (Date.now() > deadline) {
					throw new Error(`fewer than ${count} requests waited on a row lock`);
				}
				const { promise, resolve } = Promise.withResolvers<void>();
				setTimeout(resolve, 20);
				await promise;
			}
		};

		const lineUpBehindLock = async (
			intentId: string,
			first: () => Promise<Outcome>,
			second: () => Promise<Outcome>,
		) => {
			const holder = await kit.pool.connect();
			try {
				await holder.query("begin");
				await holder.query(
					"select id from payment_intents where id = $1 for update",
					[stripPrefix(intentId)],
				);
				const firstOutcome = first();
				await waitUntilBlocked(1);
				const secondOutcome = second();
				await waitUntilBlocked(2);
				await holder.query("commit");
				return await Promise.all([firstOutcome, secondOutcome]);
			} finally {
				holder.release();
			}
		};

		const storedStatus = async (refundId: string) =>
			(await kit.internalAdapter.findRefundById(refundId))?.status;

		test("process and cancel sent together for one pending KES 1,000 refund end in exactly one of PROCESSING or CANCELED, 20 times", async () => {
			const runs: Array<{
				final: string | undefined;
				processStatus: number;
				cancelStatus: number;
				loserCode: string | null;
				queuedJobs: number;
				reversalsSent: number;
				reversedTransaction: string | null;
				ownTransaction: string;
			}> = [];

			for (let run = 0; run < RUNS; run += 1) {
				const { refundId, providerTransactionId } = await seedPendingRefund();
				jobs.length = 0;
				reversalRequests.length = 0;

				const [processed, canceled] =
					run % 2 === 0
						? await Promise.all([
								processRequest(refundId),
								cancelRequest(refundId),
							])
						: (
								await Promise.all([
									cancelRequest(refundId),
									processRequest(refundId),
								])
							).reverse();

				const final = await storedStatus(refundId);
				const queuedJobs = jobs.length;
				await runQueuedReversals();
				runs.push({
					final,
					processStatus: processed!.status,
					cancelStatus: canceled!.status,
					loserCode:
						final === RefundStatus.PROCESSING
							? canceled!.code
							: processed!.code,
					queuedJobs,
					reversalsSent: reversalRequests.length,
					reversedTransaction: reversalRequests[0]?.transaction_id ?? null,
					ownTransaction: providerTransactionId,
				});
			}

			expect(
				runs.map((run) => ({
					final: run.final,
					processStatus: run.processStatus,
					cancelStatus: run.cancelStatus,
					loserCode: run.loserCode,
					queuedJobs: run.queuedJobs,
					reversalsSent: run.reversalsSent,
					reversedTransaction: run.reversedTransaction,
				})),
				"each run ends PROCESSING with the cancel refused and one reversal sent, or CANCELED with the process refused and none sent",
			).toEqual(
				runs.map((run) =>
					run.final === RefundStatus.CANCELED
						? {
								final: RefundStatus.CANCELED,
								processStatus: 400,
								cancelStatus: 200,
								loserCode: "REFUND_ALREADY_CANCELED",
								queuedJobs: 0,
								reversalsSent: 0,
								reversedTransaction: null,
							}
						: {
								final: RefundStatus.PROCESSING,
								processStatus: 200,
								cancelStatus: 409,
								loserCode: "REFUND_ALREADY_PROCESSING",
								queuedJobs: 1,
								reversalsSent: 1,
								reversedTransaction: run.ownTransaction,
							},
				),
			);
		});

		test("a process request that reached the refund first wins over a cancel waiting behind it, and one reversal request leaves the worker", async () => {
			const { intentId, refundId, providerTransactionId } =
				await seedPendingRefund();
			jobs.length = 0;

			const [processed, canceled] = await lineUpBehindLock(
				intentId,
				() => processRequest(refundId),
				() => cancelRequest(refundId),
			);
			const queuedJobs = jobs.length;
			await runQueuedReversals();

			expect({
				processed: { status: processed.status, code: processed.code },
				canceled: { status: canceled.status, code: canceled.code },
				final: await storedStatus(refundId),
				queuedJobs,
				reversalRequests: reversalRequests.map((sent) => ({
					transaction_id: sent.transaction_id,
					amount: sent.amount,
				})),
			}).toEqual({
				processed: { status: 200, code: null },
				canceled: { status: 409, code: "REFUND_ALREADY_PROCESSING" },
				final: RefundStatus.PROCESSING,
				queuedJobs: 1,
				reversalRequests: [
					{ transaction_id: providerTransactionId, amount: REFUND_AMOUNT },
				],
			});
		});

		test("a cancel request that reached the refund first wins over a process waiting behind it, and no reversal request leaves the worker", async () => {
			const { intentId, refundId } = await seedPendingRefund();
			jobs.length = 0;

			const [canceled, processed] = await lineUpBehindLock(
				intentId,
				() => cancelRequest(refundId),
				() => processRequest(refundId),
			);
			const queuedJobs = jobs.length;
			await runQueuedReversals();

			expect({
				canceled: { status: canceled.status, code: canceled.code },
				processed: { status: processed.status, code: processed.code },
				final: await storedStatus(refundId),
				queuedJobs,
				reversalRequests: reversalRequests.length,
			}).toEqual({
				canceled: { status: 200, code: null },
				processed: { status: 400, code: "REFUND_ALREADY_CANCELED" },
				final: RefundStatus.CANCELED,
				queuedJobs: 0,
				reversalRequests: 0,
			});
		});
	},
);
