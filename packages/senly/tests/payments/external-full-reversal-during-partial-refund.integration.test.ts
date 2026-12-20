import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import {
	Currency,
	PaymentIntentStatus,
	RefundStatus,
	Transaction,
	TransactionStatus,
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
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import { paymentCapturedPosting } from "@/core/ledger/postings";
import { processDarajaCallback } from "@/core/providers/daraja/process";
import { issueTransactionStatusQuery } from "@/core/providers/daraja/status-query";
import {
	handleRefundInitiation,
	handleRefundResult,
} from "@/core/queue/workers/refunds";
import type { PaymentContext } from "@/core/types/context";
import type { PaymentJobData } from "@/core/types/queues.interface";
import type { RateLimiters, RedisClient } from "@/core/types/redis";
import type { ApiVersion } from "@/core/utils/version";
import {
	createPassThroughBreakers,
	NO_CANCEL,
	stubDarajaReversal,
	testDarajaAdapterFor,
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

const VERSION: ApiVersion = "2026-11-26";
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

describe.skipIf(integrationUnavailableReason() !== null)(
	"a full reversal made outside Senly while a partial refund is in flight (real PostgreSQL)",
	() => {
		setDefaultTimeout(120_000);
		let kit: TestDatabase;
		let context: PaymentContext;
		const jobs: PaymentJobData[] = [];
		const store = new Map<string, unknown>();
		const redis = partialFake<RedisClient>({
			get: async <T>(key: string) => {
				// SAFETY: test-only in-memory Redis echoes back the stored value for each key.
				return (store.get(key) ?? null) as T | null;
			},
			set: async <T>(key: string, value: T) => {
				store.set(key, value);
			},
		});

		beforeAll(async () => {
			stubDarajaCollectEnv();
			vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "credential");
			kit = await createTestDatabase();
			context = partialFake<PaymentContext & { requestId: string }>({
				options: { version: VERSION, redis },
				version: VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: {
					payment: {
						add: async (name: string, data: PaymentJobData) => {
							jobs.push(data);
							return { id: name };
						},
						getJob: async () => undefined,
					},
				},
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "external-full-reversal",
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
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
			store.clear();
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		test("a partial refund that meets an M-PESA full reversal leaves the payment recorded as refunded in full", async () => {
			const phone = "+254744000333";
			const receipt = `TK${randomUUID().slice(0, 8).toUpperCase()}`;
			const customer = await kit.internalAdapter.createCustomer({
				email: `portal-reversal-${randomUUID()}@example.com`,
				first_name: "Wairimu",
				phone_number: phone,
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 1_000,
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
					provider_transaction_id: receipt,
					completed_at: new Date(),
				},
			);
			const payment = await kit.internalAdapter.createTransaction({
				currency: "KES",
				customer_id: customer.id,
				payment_intent_id: intent.id,
				amount: 1_000,
				type: Transaction.PAYMENT,
				status: TransactionStatus.COMPLETED,
				provider: "DARAJA",
				provider_reference: receipt,
			});
			await postLedgerGroup(
				kit.adapter,
				paymentCapturedPosting({
					...KES_MPESA,
					amount: 1_000,
					sourceId: stripPrefix(intent.id),
				}),
			);
			stubDarajaReversal(paymentRegistry, async () => {
				const originator = `oc_${randomUUID()}`;
				return {
					OriginatorConversationID: originator,
					ConversationID: `AG_${originator}`,
					ResponseCode: "0",
					ResponseDescription: "Accept the service request successfully.",
				};
			});

			// SAFETY: better-call endpoints accept direct invocation with context, body, request, and asResponse.
			const callCreateRefund = createRefund(rateLimiters) as DirectEndpoint;
			// SAFETY: asResponse: true makes the better-call endpoint resolve to a Web Response.
			const created = (await callCreateRefund({
				body: { payment_intent_id: intent.id, amount: 300 },
				context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
					headers: { "idempotency-key": randomUUID() },
				}),
				asResponse: true,
			})) as Response;
			const createdBody: { id: string } = await created.json();
			const refundId = createdBody.id;
			// SAFETY: better-call endpoints accept direct invocation with context, params, body, request, and asResponse.
			const callProcessRefund = processRefund(rateLimiters) as DirectEndpoint;
			await callProcessRefund({
				body: {},
				params: { id: refundId },
				context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
				}),
				asResponse: true,
			});
			await handleRefundInitiation(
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
				testDarajaAdapterFor({}),
			);
			const inFlight = await kit.internalAdapter.findRefundById(refundId);

			const statusOriginator = `oc_${randomUUID()}`;
			await issueTransactionStatusQuery(
				{
					transactionStatusQuery: async () => ({
						OriginatorConversationID: statusOriginator,
						ConversationID: `AG_${statusOriginator}`,
						ResponseCode: "0",
						ResponseDescription: "Accept the service request successfully.",
					}),
				},
				redis,
				{ original_conversation_id: `oc_superseded_${randomUUID()}` },
				NO_CANCEL,
			);
			await processDarajaCallback(context, {
				Result: {
					ResultType: 0,
					ResultCode: 0,
					ResultDesc: "The service request is processed successfully.",
					OriginatorConversationID: statusOriginator,
					ConversationID: `AG_${statusOriginator}`,
					TransactionID: "OEI2AK4XXX",
					ResultParameters: {
						ResultParameter: [
							{ Key: "ReceiptNo", Value: receipt },
							{ Key: "TransactionStatus", Value: "Reversed" },
							{ Key: "Amount", Value: "10" },
						],
					},
				},
			});

			const reversalOriginator = inFlight!.provider_reference!;
			await processDarajaCallback(context, {
				Result: {
					ResultType: 0,
					ResultCode: "R000001",
					ResultDesc: "The transaction has already been reversed",
					OriginatorConversationID: reversalOriginator,
					ConversationID: `AG_${reversalOriginator}`,
					TransactionID: "OEI2AK4YYY",
				},
			});
			for (const job of jobs.splice(0)) {
				if (job.type !== "refund_result") continue;
				await handleRefundResult(
					job.data,
					context,
					kit.internalAdapter,
					kit.adapter,
					VERSION,
				);
			}

			const refunds = await kit.internalAdapter.findRefundsByPaymentIntent(
				intent.id,
			);
			const transaction = await kit.internalAdapter.findTransactionById(
				payment.id,
			);
			const violations = await checkLedgerConservation(kit.adapter);
			const refundedInFull = refunds
				.filter((refund) => refund.status === RefundStatus.SUCCEEDED)
				.reduce((sum, refund) => sum + refund.amount, 0);

			expect(
				refundedInFull,
				JSON.stringify({
					inFlight: inFlight?.status,
					payment: transaction?.status,
					refunds: refunds.map((refund) => [
						refund.amount,
						refund.status,
						refund.reason,
					]),
					ledgerViolations: violations.length,
				}),
			).toBe(1_000);
		});
	},
);
