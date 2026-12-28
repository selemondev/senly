import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import { definePaymentProvider, type RefundInput } from "@senly/provider";
import { createProviderSandbox } from "@senly/provider/testing";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { RefundStatus } from "@senly/shared";
import { Redis } from "ioredis";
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
import { createSenly } from "@/core/init";
import { refundSendJobId } from "@/core/queue/queues/jobs";
import { handleRefundSend } from "@/core/queue/workers/neutral-refunds";
import type { PaymentContext } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import type { RateLimiters } from "@/core/types/redis";
import type { JsonValue } from "@/core/utils/metadata";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { buy } from "@/test-support/hosted-checkout";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import {
	createTestRedis,
	redisUnavailableReason,
	type TestRedis,
} from "@/test-support/redis-harness";

const skip = integrationUnavailableReason() ?? redisUnavailableReason();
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
	"process and cancel of one pending refund sent together (real PostgreSQL and Redis)",
	() => {
		setDefaultTimeout(180_000);
		let kit: TestDatabase;
		let context: PaymentContext;
		let billing: ReturnType<typeof createSenly<SenlyOptions>>;
		let redis: TestRedis;
		let client: Redis;
		const reversalRequests: RefundInput[] = [];
		const account = "merchant-account";
		const sandbox = createProviderSandbox({
			account,
			nextAction: { type: "redirect", url: "https://pay.example/checkout" },
		});
		const gateway = definePaymentProvider({
			id: "gateway",
			name: "Gateway",
			version: 1,
			methods: {
				card: {
					type: "card",
					name: "Card",
					flow: "HOSTED",
					currencies: ["KES"],
				},
			},
			create() {
				return {
					account,
					collect: sandbox.collect,
					refund: {
						async send(input) {
							reversalRequests.push(input);
							return {
								kind: "started",
								providerReference: "return-" + input.reference,
							};
						},
						async query() {
							return { status: "pending" };
						},
					},
				};
			},
		});

		beforeAll(async () => {
			vi.stubEnv("NODE_ENV", "development");
			vi.stubEnv("SENLY_STUDIO", "1");
			vi.stubEnv("SENLY_SECRET", randomUUID() + randomUUID());
			[kit, redis] = await Promise.all([
				createTestDatabase(),
				createTestRedis(),
			]);
			client = new Redis({
				host: redis.host,
				port: redis.port,
				lazyConnect: true,
			});
			await client.connect();
			billing = createSenly<SenlyOptions>({
				version: DEFAULT_VERSION,
				baseURL: "https://merchant.example",
				basePath: "/billing",
				database: () => kit.adapter,
				redis: ioRedisAdapter({ client }),
				providers: { shop: gateway() },
				telemetry: { enabled: false },
			});
			context = await billing.$context;
		}, 180000);
		afterAll(async () => {
			await billing?.close();
			client?.disconnect();
			await Promise.allSettled([kit?.teardown(), redis?.teardown()]);
			vi.unstubAllEnvs();
		});
		beforeEach(async () => {
			await kit.reset();
			reversalRequests.length = 0;
		});

		const request = (method: string) =>
			new Request("https://merchant.example.com", {
				method,
				headers: { "idempotency-key": randomUUID() },
			});

		const callRefund = (
			endpoint: RefundEndpoint,
			input: { body: Record<string, JsonValue>; params?: { id: string } },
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

		const create = (body: Record<string, JsonValue>) =>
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

		const seedPendingRefund = async () => {
			const order = await buy(billing, randomUUID(), "KES", REFUND_AMOUNT / 2);
			await order.pay();
			const session = await billing.checkout.sessions.retrieve({
				id: order.id,
			});
			const intent = await context.internalAdapter.findPaymentIntentById(
				session.payment_intent_id!,
			);
			if (!intent?.latest_attempt)
				throw new Error("Expected a checkout attempt.");
			const attempt = await context.internalAdapter.findPaymentAttempt(
				intent.latest_attempt.id,
			);
			if (!attempt?.reference)
				throw new Error("Missing checkout attempt reference.");
			const providerTransactionId = randomUUID();
			sandbox.confirm(attempt.reference, providerTransactionId, new Date());
			await order.check();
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

		const runQueuedReversals = async (id: string) => {
			const job = await context.internalQueues!.payment.getJob(
				refundSendJobId(id),
			);
			if (!job) return 0;
			if (job.data.type !== "refund_send")
				throw new Error("Expected refund job.");
			await handleRefundSend(job.data.data, {
				context,
				internalAdapter: context.internalAdapter,
				adapter: context.adapter,
				apiVersion: DEFAULT_VERSION,
			});
			return 1;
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
				const queuedJobs = await runQueuedReversals(refundId);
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
					reversedTransaction:
						reversalRequests[0]?.originalTransactionId ?? null,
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

			const [processed, canceled] = await lineUpBehindLock(
				intentId,
				() => processRequest(refundId),
				() => cancelRequest(refundId),
			);
			const queuedJobs = await runQueuedReversals(refundId);

			expect({
				processed: { status: processed.status, code: processed.code },
				canceled: { status: canceled.status, code: canceled.code },
				final: await storedStatus(refundId),
				queuedJobs,
				reversalRequests: reversalRequests.map((sent) => ({
					transaction_id: sent.originalTransactionId,
					amount: sent.money.amount,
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

			const [canceled, processed] = await lineUpBehindLock(
				intentId,
				() => cancelRequest(refundId),
				() => processRequest(refundId),
			);
			const queuedJobs = await runQueuedReversals(refundId);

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
