import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import { Currency, PaymentIntentStatus, RefundStatus } from "@senly/shared";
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
import * as z from "zod";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { createRefund, processRefund } from "@/core/api/routes/refunds/index";
import { stripPrefix } from "@/core/db/utils";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import { paymentCapturedPosting } from "@/core/ledger/postings";
import { processDarajaCallback } from "@/core/providers/daraja/process";
import { issuedTransactionStatusQueryKey } from "@/core/providers/daraja/status-query";
import type { DarajaClient } from "@/core/providers/daraja/types";
import { bullmq, loadBullmq } from "@/core/queue/bullmq";
import { refundCheckJobId } from "@/core/queue/queues/jobs";
import { handleRefundCheck } from "@/core/queue/workers/neutral-refunds";
import type { DarajaAdapterResolver } from "@/core/queue/workers/provider-calls";
import {
	handleRefundInitiation,
	handleRefundResult,
} from "@/core/queue/workers/refunds";
import type { PaymentRequestContext } from "@/core/types/context";
import type { PaymentJobData } from "@/core/types/queues.interface";
import type { RateLimiters, RedisClient } from "@/core/types/redis";
import type { ApiVersion } from "@/core/utils/version";
import {
	createDarajaRegistry,
	createPassThroughBreakers,
	createTestDarajaAdapter,
	stubDarajaReversal,
} from "@/test-support/daraja";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { KES_MPESA } from "@/test-support/ledger-network";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const paymentRegistry = createTestPaymentRegistry();

const skip = integrationUnavailableReason();
const VERSION: ApiVersion = "2026-11-26";
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

const IdBodySchema = z.object({ id: z.string() });

type CreateRefundBody = {
	payment_intent_id: string;
	amount: number;
};

type Outcome = {
	status: number;
	code: string | null;
	body: { id: string } | null;
};

const unusedDarajaAdapter: DarajaAdapterResolver = () => {
	throw new Error("unexpected darajaAdapterFor call");
};

const settle = async (operation: () => Promise<Response>): Promise<Outcome> => {
	try {
		const response = await operation();
		return {
			status: response.status,
			code: null,
			body: IdBodySchema.parse(await response.json()),
		};
	} catch (error) {
		const cause = error instanceof EndpointError ? error.cause : error;
		if (cause instanceof ApiError) {
			return {
				status: Number(cause.statusCode),
				code: cause.errorCode,
				body: null,
			};
		}
		return { status: 500, code: String(cause), body: null };
	}
};

describe.skipIf(skip !== null)(
	"replacement refunds while a reversal is unconfirmed (real PostgreSQL)",
	() => {
		setDefaultTimeout(120_000);
		let kit: TestDatabase;
		let context: PaymentRequestContext;
		const jobs: Array<{ data: PaymentJobData }> = [];
		let refuseStatusCheck = false;

		beforeAll(async () => {
			stubDarajaCollectEnv();
			vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "credential");
			kit = await createTestDatabase();
			context = partialFake<PaymentRequestContext>({
				options: {
					version: VERSION,
					redis: partialFake<RedisClient>({
						get: async () => null,
						set: async () => {},
					}),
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
							if (
								refuseStatusCheck &&
								(name === "payment:refund_check" ||
									name === "refund:reversal_status_check")
							) {
								refuseStatusCheck = false;
								throw new Error("Redis refused the job");
							}
							jobs.push({ data });
							return { id: name };
						},
					},
				},
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "refund-replacement",
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					logWarning: () => {},
					error: () => {},
				},
				paymentRegistry,
			});
		}, 180_000);

		afterAll(async () => {
			vi.unstubAllEnvs();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			jobs.length = 0;
			refuseStatusCheck = false;
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		// SAFETY: createPaymentEndpoint returns a callable endpoint with this signature.
		const createRefundRoute = createRefund(rateLimiters) as DirectEndpoint;
		// SAFETY: createPaymentEndpoint returns a callable endpoint with this signature.
		const processRefundRoute = processRefund(rateLimiters) as DirectEndpoint;

		const create = (body: CreateRefundBody) =>
			settle(async () => {
				const response = await createRefundRoute({
					body,
					context,
					request: new Request("https://merchant.example.com", {
						method: "POST",
						headers: { "idempotency-key": randomUUID() },
					}),
					asResponse: true,
				});
				if (!(response instanceof Response)) {
					throw new TypeError("route did not return a Response");
				}
				return response;
			});

		const process = (refundId: string) =>
			settle(async () => {
				const response = await processRefundRoute({
					body: {},
					params: { id: refundId },
					context,
					request: new Request("https://merchant.example.com", {
						method: "POST",
					}),
					asResponse: true,
				});
				if (!(response instanceof Response)) {
					throw new TypeError("route did not return a Response");
				}
				return response;
			});

		const seedSucceededIntent = async (amount: number) => {
			const phone = `+2547001${String(Math.floor(Math.random() * 1e5)).padStart(5, "0")}`;
			const customer = await kit.internalAdapter.createCustomer({
				email: `refund-${randomUUID()}@example.com`,
				first_name: "Akinyi",
				phone_number: phone,
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount,
				currency: Currency.KES,
				phone_number: phone,
				customer_id: customer.id,
				provider: "DARAJA",
			});
			await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{
					status: PaymentIntentStatus.SUCCEEDED,
					provider_transaction_id: `MPESA_${randomUUID().slice(0, 8)}`,
					completed_at: new Date(),
				},
			);
			await postLedgerGroup(
				kit.adapter,
				paymentCapturedPosting({
					...KES_MPESA,
					amount,
					sourceId: stripPrefix(intent.id),
				}),
			);
			return intent;
		};

		const reverse = vi.fn<DarajaClient["reversalRequest"]>();
		const acceptReversals = () =>
			stubDarajaReversal(
				paymentRegistry,
				reverse.mockImplementation(async () => {
					const originator = `oc_${randomUUID()}`;
					return {
						OriginatorConversationID: originator,
						ConversationID: `AG_${originator}`,
						ResponseCode: "0",
						ResponseDescription: "Accept the service request successfully.",
					};
				}),
			);

		const initiate = (refundId: string) =>
			handleRefundInitiation(
				{
					refund_id: refundId,
					provider: "DARAJA",
					provider_account_id: "600000",
				},
				context,
				kit.internalAdapter,
				kit.adapter,
				VERSION,
				createPassThroughBreakers(),
				unusedDarajaAdapter,
			);

		const deliverFailedResult = async (refundId: string) => {
			const refund = await kit.internalAdapter.findRefundById(refundId);
			const originator = refund!.provider_reference!;
			await processDarajaCallback(context, {
				Result: {
					ResultType: 0,
					ResultCode: 1,
					ResultDesc: "The balance is insufficient for the transaction.",
					OriginatorConversationID: originator,
					ConversationID: `AG_${originator}`,
					TransactionID: `RVS_${originator.slice(3, 11)}`,
				},
			});
			for (const job of jobs.splice(0)) {
				if (job.data.type !== "refund_result") continue;
				await handleRefundResult(
					job.data.data,
					context,
					kit.internalAdapter,
					kit.adapter,
					VERSION,
				);
			}
		};

		const confirmFailedByStatusQuery = async (refundId: string) => {
			const refund = await kit.internalAdapter.findRefundById(refundId);
			const originator = refund!.provider_reference!;
			const query = `oc_query_${randomUUID()}`;
			const job = jobs.find(({ data }) => data.type === "refund_check")?.data;
			if (job?.type !== "refund_check") throw new Error("missing refund check");
			const requests: string[] = [];
			const registry = createDarajaRegistry(
				createTestDarajaAdapter({
					transactionStatusQuery: async (request) => {
						requests.push(request.original_conversation_id ?? "");
						return {
							OriginatorConversationID: query,
							ConversationID: `AG_${query}`,
							ResponseCode: "0",
							ResponseDescription: "Accepted",
						};
					},
				}),
			);
			const check = () =>
				handleRefundCheck(job.data, {
					context: { ...context, paymentRegistry: registry },
					internalAdapter: kit.internalAdapter,
					adapter: kit.adapter,
					apiVersion: VERSION,
				});
			await check();
			expect(requests).toEqual([originator]);
			await processDarajaCallback(
				{
					...context,
					options: {
						...context.options,
						redis: partialFake<RedisClient>({
							get: async (key: string) =>
								key === issuedTransactionStatusQueryKey(query)
									? { original_conversation_id: originator }
									: null,
							set: async () => {},
						}),
					},
				},
				{
					Result: {
						ResultType: 0,
						ResultCode: 0,
						ResultDesc: "The service request is processed successfully.",
						OriginatorConversationID: query,
						ConversationID: `AG_${query}`,
						TransactionID: `RVS_${query}`,
						ResultParameters: {
							ResultParameter: [
								{ Key: "ReceiptNo", Value: `RVS_${originator}` },
								{ Key: "TransactionStatus", Value: "Declined" },
								{ Key: "Amount", Value: "10" },
							],
						},
					},
				},
			);
			for (const job of jobs.splice(0)) {
				if (job.data.type !== "refund_result") continue;
				await handleRefundResult(
					job.data.data,
					context,
					kit.internalAdapter,
					kit.adapter,
					VERSION,
				);
			}
			expect((await check()).status).toBe("closed");
			expect(requests).toEqual([originator]);
		};

		test("a new refund is refused while an earlier refund's failed reversal is unconfirmed by M-PESA", async () => {
			acceptReversals();
			const intent = await seedSucceededIntent(1_000);
			const first = await create({
				payment_intent_id: intent.id,
				amount: 1_000,
			});
			await process(first.body!.id);
			await initiate(first.body!.id);
			await deliverFailedResult(first.body!.id);
			const failed = await kit.internalAdapter.findRefundById(first.body!.id);
			const retry = await process(first.body!.id);

			const replacement = await create({
				payment_intent_id: intent.id,
				amount: 1_000,
			});

			expect(failed?.status).toBe(RefundStatus.FAILED);
			expect(retry.code).toBe("REFUND_REVERSAL_UNCONFIRMED");
			expect({
				status: replacement.status,
				code: replacement.code,
			}).toEqual({ status: 409, code: "REFUND_REVERSAL_UNCONFIRMED" });
		});

		test("a refund result job that could not queue the reversal check queues it on its retry", async () => {
			acceptReversals();
			const intent = await seedSucceededIntent(1_000);
			const refund = await create({
				payment_intent_id: intent.id,
				amount: 1_000,
			});
			await process(refund.body!.id);
			await initiate(refund.body!.id);
			const originator = (await kit.internalAdapter.findRefundById(
				refund.body!.id,
			))!.provider_reference!;
			await processDarajaCallback(context, {
				Result: {
					ResultType: 0,
					ResultCode: 1,
					ResultDesc: "The balance is insufficient for the transaction.",
					OriginatorConversationID: originator,
					ConversationID: `AG_${originator}`,
					TransactionID: `RVS_${originator.slice(3, 11)}`,
				},
			});
			const resultJob = jobs.splice(0).find(
				(
					queued,
				): queued is {
					data: Extract<PaymentJobData, { type: "refund_result" }>;
				} => queued.data.type === "refund_result",
			);
			if (!resultJob) throw new Error("expected refund_result job");
			const runResultJob = () =>
				handleRefundResult(
					resultJob.data.data,
					context,
					kit.internalAdapter,
					kit.adapter,
					VERSION,
				);

			refuseStatusCheck = true;
			const firstRun = await runResultJob().then(
				() => "completed",
				(error: Error) => error.message,
			);
			const afterFirstRun = jobs.map((queued) => queued.data.type);
			await runResultJob();

			expect({
				firstRun,
				afterFirstRun,
				afterRetry: jobs.map((queued) => queued.data.type),
				status: (await kit.internalAdapter.findRefundById(refund.body!.id))
					?.status,
			}).toEqual({
				firstRun: "Redis refused the job",
				afterFirstRun: [],
				afterRetry: ["refund_check"],
				status: RefundStatus.FAILED,
			});
		});

		test("an active check that discovers an unconfirmed failure schedules its own follow-up", async () => {
			await loadBullmq();
			acceptReversals();
			const intent = await seedSucceededIntent(1_000);
			const first = await create({
				payment_intent_id: intent.id,
				amount: 1_000,
			});
			const id = first.body!.id;
			await process(id);
			await initiate(id);
			const refund = await kit.internalAdapter.findRefundById(id);
			await kit.pool.query(
				`insert into provider_callbacks (id, provider, route, kind, headers, provider_code, provider_reference, refund_id, currency)
				 values ($1, 'DARAJA', '/reversal', 'reversal', '{}', '1', $2, $3, 'KES')`,
				[randomUUID(), refund!.provider_reference, stripPrefix(id)],
			);
			const delayed: PaymentJobData[] = [];
			const run = handleRefundCheck(
				{ refund_id: id, attempt: 23 },
				{
					context,
					internalAdapter: kit.internalAdapter,
					adapter: kit.adapter,
					apiVersion: VERSION,
					job: {
						id: refundCheckJobId(id),
						queueName: "payment",
						name: "payment:refund_check",
						updateData: async (data) => {
							delayed.push(data);
						},
						moveToDelayed: async () => {},
					},
				},
			);
			await expect(run).rejects.toBeInstanceOf(bullmq().DelayedError);
			expect((await kit.internalAdapter.findRefundById(id))?.status).toBe(
				RefundStatus.FAILED,
			);
			expect(delayed).toEqual([
				{
					type: "refund_check",
					data: { refund_id: id, attempt: 0, network: "mpesa" },
				},
			]);
		});

		test("the refundable amount is free again once M-PESA confirms the earlier reversal failed", async () => {
			acceptReversals();
			const intent = await seedSucceededIntent(1_000);
			const first = await create({
				payment_intent_id: intent.id,
				amount: 1_000,
			});
			await process(first.body!.id);
			await initiate(first.body!.id);
			await deliverFailedResult(first.body!.id);
			await confirmFailedByStatusQuery(first.body!.id);
			const confirmed = await kit.internalAdapter.findRefundById(
				first.body!.id,
			);

			const replacement = await create({
				payment_intent_id: intent.id,
				amount: 1_000,
			});
			await process(replacement.body!.id);
			await initiate(replacement.body!.id);
			const sent = await kit.internalAdapter.findRefundById(
				replacement.body!.id,
			);

			expect(confirmed?.status).toBe(RefundStatus.FAILED);
			expect(confirmed?.provider_metadata).toHaveProperty(
				"reversal_failure_confirmed_at_ms",
			);
			expect(replacement.status).toBe(201);
			expect(sent?.status).toBe(RefundStatus.PROCESSING);
			expect(sent?.provider_reference).toEqual(expect.any(String));
		});
	},
);
