import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import {
	Currency,
	PaymentIntentStatus,
	PaymentProviders,
	RefundReason,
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
import {
	cancelRefund,
	createRefund,
	processRefund,
} from "@/core/api/routes/refunds/index";
import { stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import { paymentCapturedPosting } from "@/core/ledger/postings";
import { recordExternalReversal } from "@/core/payments/external-reversal";
import { markReversalResultNotReceived } from "@/core/payments/refund-reversal-claim";
import { DarajaProviderError } from "@/core/providers/daraja/client";
import { DARAJA_TOKEN_FETCH_FAILURE_CODE } from "@/core/providers/daraja/initiation-outcome";
import { processDarajaCallback } from "@/core/providers/daraja/process";
import { issuedTransactionStatusQueryKey } from "@/core/providers/daraja/status-query";
import type {
	DarajaClient,
	ReversalResponse,
} from "@/core/providers/daraja/types";
import {
	handleRefundInitiation,
	handleRefundResult,
	markRefundInitiationExhausted,
} from "@/core/queue/workers/worker";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import {
	createPassThroughBreakers,
	stubDarajaReversal,
} from "@/test-support/daraja";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import {
	createInactivePaymentRegistry,
	inactiveRefusal,
} from "@/test-support/inactive-payment-registry";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const paymentRegistry = createTestPaymentRegistry();

const skip = integrationUnavailableReason();
const VERSION = "2026-08-27";
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

const darajaError = (code: string, status: number) => {
	try {
		DarajaProviderError(code, status, "Daraja error");
	} catch (error) {
		return error;
	}
	throw new Error("DarajaProviderError did not throw");
};

type RefundBody = { id: string; amount: number; status: string };
type Outcome = { status: number; code: string | null; body: RefundBody | null };

const settle = async (operation: () => Promise<Response>): Promise<Outcome> => {
	try {
		const response = await operation();
		return {
			status: response.status,
			code: null,
			body: (await response.json()) as RefundBody,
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

const reversalResult = (args: {
	originator: string;
	conversation: string;
	code: number | string;
	transactionId?: string;
}) => ({
	Result: {
		ResultType: 0,
		ResultCode: args.code,
		ResultDesc: "The service request is processed successfully.",
		OriginatorConversationID: args.originator,
		ConversationID: args.conversation,
		TransactionID: args.transactionId ?? "RVS000000",
	},
});

describe.skipIf(skip !== null)(
	"refund reversals (real PostgreSQL)",
	{ timeout: 120_000 },
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;
		const jobs: Array<{
			name: string;
			data: { type: string; data: never };
			jobId?: string;
		}> = [];
		let failEnqueue = false;
		let loseEnqueueReply = false;

		beforeAll(async () => {
			vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "credential");
			kit = await createTestDatabase();
			context = {
				options: {
					version: VERSION,
					redis: { get: async () => null, set: async () => "OK" },
				},
				version: VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: {
					payment: {
						add: async (
							name: string,
							data: never,
							opts?: { jobId?: string },
						) => {
							if (failEnqueue) throw new Error("Redis connection lost");
							jobs.push({ name, data, jobId: opts?.jobId });
							if (loseEnqueueReply) throw new Error("Redis reply lost");
							return { id: name };
						},
					},
				},
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "refund-reversal",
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
		}, 180_000);

		afterAll(async () => {
			vi.unstubAllEnvs();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			jobs.length = 0;
			failEnqueue = false;
			loseEnqueueReply = false;
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		const create = (body: Record<string, unknown>, key = randomUUID()) =>
			settle(
				async () =>
					(await (createRefund(rateLimiters) as DirectEndpoint)({
						body,
						context,
						request: new Request("https://merchant.example.com", {
							method: "POST",
							headers: { "idempotency-key": key },
						}),
						asResponse: true,
					})) as Response,
			);

		const process = (refundId: string) =>
			settle(
				async () =>
					(await (processRefund(rateLimiters) as DirectEndpoint)({
						body: {},
						params: { id: refundId },
						context,
						request: new Request("https://merchant.example.com", {
							method: "POST",
						}),
						asResponse: true,
					})) as Response,
			);

		const cancel = (refundId: string) =>
			settle(
				async () =>
					(await (cancelRefund(rateLimiters) as DirectEndpoint)({
						body: {},
						params: { id: refundId },
						context,
						request: new Request("https://merchant.example.com", {
							method: "POST",
						}),
						asResponse: true,
					})) as Response,
			);

		let seededCustomers = 0;
		const seedSucceededIntent = async (amount: number) => {
			seededCustomers += 1;
			const phone = `+2547000${String(seededCustomers).padStart(5, "0")}`;
			const customer = await kit.internalAdapter.createCustomer({
				email: `refund-${randomUUID()}@example.com`,
				first_name: "Wanjiru",
				phone_number: phone,
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount,
				currency: Currency.KES,
				phone_number: phone,
				customer_id: customer.id,
				provider: PaymentProviders.DARAJA,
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
				paymentCapturedPosting({ amount, sourceId: stripPrefix(intent.id) }),
			);
			return intent;
		};

		const stubReverse = (impl: DarajaClient["reversalRequest"]) => {
			const reverse = vi.fn(impl);
			stubDarajaReversal(paymentRegistry, reverse);
			return reverse;
		};

		const accepted =
			(originator: string, conversation: string) =>
			async (): Promise<ReversalResponse> => ({
				OriginatorConversationID: originator,
				ConversationID: conversation,
				ResponseCode: "0",
				ResponseDescription: "Accept the service request successfully.",
			});

		const initiate = (refundId: string, runContext = context) =>
			handleRefundInitiation(
				{
					refund_id: refundId,
					provider: PaymentProviders.DARAJA,
					provider_account_id: "600000",
				},
				runContext,
				kit.internalAdapter,
				kit.adapter,
				VERSION as never,
				createPassThroughBreakers(),
				{} as never,
			);

		const runResultJobs = async () => {
			const pending = jobs
				.splice(0)
				.filter((job) => job.data.type === "refund_result");
			for (const job of pending) {
				await handleRefundResult(
					job.data.data,
					context,
					kit.internalAdapter,
					kit.adapter,
					VERSION as never,
				);
			}
			return pending.length;
		};

		const refundLedgerRows = async (refundId: string) => {
			const { rows } = await kit.pool.query(
				"select id from ledger_entries where source_type = 'refund' and source_id = $1",
				[stripPrefix(refundId)],
			);
			return rows.length;
		};

		const sendRefund = async (
			intentId: string,
			amount: number,
			originator: string,
		) => {
			const refund = await create({ payment_intent_id: intentId, amount });
			await process(refund.body!.id);
			stubReverse(accepted(originator, `AG_${originator}`));
			await initiate(refund.body!.id);
			jobs.length = 0;
			return refund.body!.id;
		};

		const sentRefund = async (amount: number, originator: string) => {
			const intent = await seedSucceededIntent(amount);
			return {
				intent,
				refundId: await sendRefund(intent.id, amount, originator),
			};
		};

		const deliverResult = async (originator: string, code: number | string) => {
			const outcome = await processDarajaCallback(
				context as never,
				reversalResult({
					originator,
					conversation: `AG_${originator}`,
					code,
					transactionId: `RVS_${originator}`,
				}),
			);
			await runResultJobs();
			return outcome;
		};

		const confirmReversalFailed = async (originator: string) => {
			const query = `oc_query_${randomUUID()}`;
			await processDarajaCallback(
				{
					...context,
					options: {
						...context.options,
						redis: {
							get: async (key: string) =>
								key === issuedTransactionStatusQueryKey(query)
									? { original_conversation_id: originator }
									: null,
							set: async () => "OK",
						},
					},
				} as never,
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
			await runResultJobs();
		};

		test.each([
			["0", RefundStatus.SUCCEEDED, 2],
			["R000001", RefundStatus.SUCCEEDED, 2],
			["R000002", RefundStatus.FAILED, 0],
		] as const)(
			"a reversal Result with string ResultCode %s resolves the refund",
			async (code, status, ledgerRows) => {
				const originator = `oc_${randomUUID()}`;
				const { refundId } = await sentRefund(1_000, originator);

				const outcome = await deliverResult(originator, code);
				const refund = await kit.internalAdapter.findRefundById(refundId);

				expect(outcome).toMatchObject({ kind: "reversal", matched: true });
				expect(refund?.status).toBe(status);
				expect(await refundLedgerRows(refundId)).toBe(ledgerRows);
				expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
				if (status === RefundStatus.FAILED) {
					expect((refund?.last_error as { code?: string } | null)?.code).toBe(
						"reversal_missing_transaction",
					);
				}
			},
		);

		test("R000001 fails a refund when another refund already reversed the receipt", async () => {
			const intent = await seedSucceededIntent(2_000);
			const first = `oc_${randomUUID()}`;
			const firstId = await sendRefund(intent.id, 1_000, first);
			await deliverResult(first, "0");
			const second = `oc_${randomUUID()}`;
			const secondId = await sendRefund(intent.id, 1_000, second);

			await deliverResult(second, "R000001");
			const refund = await kit.internalAdapter.findRefundById(secondId);

			expect((await kit.internalAdapter.findRefundById(firstId))?.status).toBe(
				RefundStatus.SUCCEEDED,
			);
			expect(refund?.status).toBe(RefundStatus.FAILED);
			expect((refund?.last_error as { code?: string } | null)?.code).toBe(
				"refund_exceeds_refundable",
			);
			expect(await refundLedgerRows(secondId)).toBe(0);
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});

		test("R000001 settles the refund and logs the unrecorded amount when a partial external reversal already holds the receipt", async () => {
			const intent = await seedSucceededIntent(3_000);
			const receipt = `MPESA_${randomUUID().slice(0, 8)}`;
			await kit.internalAdapter.createTransaction({
				customer_id: intent.customer_id,
				payment_intent_id: intent.id,
				amount: 3_000,
				type: Transaction.PAYMENT,
				status: TransactionStatus.COMPLETED,
				payment_provider: PaymentProviders.DARAJA,
				provider_reference: receipt,
			});
			const originator = `oc_${randomUUID()}`;
			const refundId = await sendRefund(intent.id, 1_000, originator);
			await recordExternalReversal(
				kit.internalAdapter,
				kit.adapter,
				{ paymentIntentId: intent.id, providerReference: receipt, amount: 500 },
				{ apiVersion: VERSION },
			);
			const findRefunds = kit.internalAdapter.findRefundsByPaymentIntent.bind(
				kit.internalAdapter,
			);
			vi.spyOn(
				kit.internalAdapter,
				"findRefundsByPaymentIntent",
			).mockImplementationOnce(async (id) =>
				(await findRefunds(id)).filter(
					(refund) => refund.reason !== RefundReason.EXTERNAL_REVERSAL,
				),
			);
			const warn = vi.spyOn(context.logger, "warn");

			await deliverResult(originator, "R000001");

			expect((await kit.internalAdapter.findRefundById(refundId))?.status).toBe(
				RefundStatus.SUCCEEDED,
			);
			expect(warn).toHaveBeenCalledWith(
				expect.any(String),
				expect.objectContaining({
					code: "DARAJA_REVERSAL_NOT_RECORDED",
					unrecordedAmount: 1_500,
				}),
			);
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});

		const processedRefund = async (amount: number) => {
			const intent = await seedSucceededIntent(amount);
			const refund = await create({ payment_intent_id: intent.id, amount });
			await process(refund.body!.id);
			return { intent, refundId: refund.body!.id };
		};

		const exhaust = (refundId: string, cause: unknown) =>
			markRefundInitiationExhausted(
				context,
				kit.internalAdapter,
				kit.adapter,
				VERSION as never,
				refundId,
				cause,
			);

		test("a Daraja 5xx on a reversal is sent once and never frees the balance", async () => {
			const { intent, refundId } = await processedRefund(1_000);
			const reverse = stubReverse(async () => {
				throw darajaError("500.003.1001", 503);
			});

			let rethrows = 0;
			for (let attempt = 1; attempt <= 3; attempt += 1) {
				await initiate(refundId).catch(() => {
					rethrows += 1;
				});
			}
			await exhaust(refundId, darajaError("500.003.1001", 503));
			const second = await create({
				payment_intent_id: intent.id,
				amount: 1_000,
			});
			const refund = await kit.internalAdapter.findRefundById(refundId);

			expect(rethrows).toBe(0);
			expect(reverse).toHaveBeenCalledTimes(1);
			expect(refund?.status).toBe(RefundStatus.PROCESSING);
			expect((refund?.last_error as { code?: string } | null)?.code).toBe(
				"reversal_outcome_unknown",
			);
			expect(second.status).not.toBe(201);
		});

		const retryUntilExhausted = async (
			refundId: string,
			runContext = context,
		) => {
			let cause: unknown = null;
			for (let attempt = 1; attempt <= 3; attempt += 1) {
				await initiate(refundId, runContext).catch((error: unknown) => {
					cause = error;
				});
			}
			await exhaust(refundId, cause);
			return cause;
		};

		test("a reversal queued while M-PESA is inactive ends FAILED with payment_method_inactive and sends nothing", async () => {
			const { refundId } = await processedRefund(1_000);
			const reverse = stubReverse(accepted("oc_inactive", "AG_inactive"));

			const cause = await retryUntilExhausted(refundId, {
				...context,
				paymentRegistry: createInactivePaymentRegistry(),
			});
			const refund = await kit.internalAdapter.findRefundById(refundId);

			expect(cause).toMatchObject({ errorCode: "PAYMENT_METHOD_INACTIVE" });
			expect(reverse).toHaveBeenCalledTimes(0);
			expect(refund?.status).toBe(RefundStatus.FAILED);
			expect(refund?.last_error).toMatchObject({
				code: "payment_method_inactive",
			});
		});

		test("POST /refunds/:id/process answers the operator PAYMENT_METHOD_INACTIVE while M-PESA is inactive and queues no reversal", async () => {
			const intent = await seedSucceededIntent(1_000);
			const created = await create({
				payment_intent_id: intent.id,
				amount: 1_000,
			});
			jobs.length = 0;

			const refusal = await inactiveRefusal(() =>
				(processRefund(rateLimiters) as DirectEndpoint)({
					body: {},
					params: { id: created.body!.id },
					context: {
						...context,
						paymentRegistry: createInactivePaymentRegistry(),
					},
					request: new Request("https://merchant.example.com", {
						method: "POST",
					}),
				}),
			);

			expect(refusal).toEqual({
				status: 400,
				code: "PAYMENT_METHOD_INACTIVE",
				audience: "operator",
			});
			expect(
				(await kit.internalAdapter.findRefundById(created.body!.id))?.status,
			).toBe(created.body!.status);
			expect(jobs).toHaveLength(0);
		});

		test("a token failure on a reversal keeps its outcome after retries run out", async () => {
			const { refundId } = await processedRefund(1_000);
			const reverse = stubReverse(async () => {
				throw new ApiError(
					"Could not get a Daraja access token.",
					DARAJA_TOKEN_FETCH_FAILURE_CODE,
					503,
				);
			});

			await retryUntilExhausted(refundId);
			const refund = await kit.internalAdapter.findRefundById(refundId);

			expect(reverse).toHaveBeenCalledTimes(3);
			expect(refund?.status).toBe(RefundStatus.FAILED);
			expect(refund?.last_error).toMatchObject({
				code: "refund_initiation_failed",
			});
		});

		test("a re-delivered initiation job never re-sends a reversal whose ack was lost", async () => {
			const { refundId } = await processedRefund(1_000);
			const reverse = stubReverse(accepted("oc_lost", "AG_lost"));
			const realUpdate = kit.internalAdapter.updateRefund;
			let failed = false;
			vi.spyOn(kit.internalAdapter, "updateRefund").mockImplementation(
				async (id, data) => {
					if (!failed && data.provider_reference === "oc_lost") {
						failed = true;
						throw new Error("connection terminated");
					}
					return realUpdate(id, data);
				},
			);

			const attempts = await Promise.allSettled([
				initiate(refundId),
				initiate(refundId),
				initiate(refundId),
			]);
			await initiate(refundId);
			await exhaust(refundId, new Error("connection terminated"));
			const refund = await kit.internalAdapter.findRefundById(refundId);

			expect(attempts.filter((a) => a.status === "rejected")).toHaveLength(1);
			expect(reverse).toHaveBeenCalledTimes(1);
			expect(refund?.status).toBe(RefundStatus.PROCESSING);
		});

		test("12 concurrent initiation jobs for one refund send one reversal", async () => {
			const { refundId } = await processedRefund(1_000);
			const reverse = stubReverse(accepted("oc_once", "AG_once"));

			await Promise.all(Array.from({ length: 12 }, () => initiate(refundId)));
			const refund = await kit.internalAdapter.findRefundById(refundId);

			expect(reverse).toHaveBeenCalledTimes(1);
			expect(refund?.provider_reference).toBe("oc_once");
		});

		test("a definitive rejection is re-sent on retry and FAILED only after the provider refused", async () => {
			const { refundId } = await processedRefund(1_000);
			const reverse = stubReverse(async () => {
				throw darajaError("400.002.02", 400);
			});

			for (let attempt = 1; attempt <= 3; attempt += 1) {
				await initiate(refundId).catch(() => {});
			}
			await exhaust(refundId, darajaError("400.002.02", 400));
			const failed = await kit.internalAdapter.findRefundById(refundId);
			const retried = await process(refundId);
			const resend = stubReverse(accepted("oc_retry", "AG_retry"));
			await initiate(refundId);

			expect(reverse).toHaveBeenCalledTimes(3);
			expect(failed?.status).toBe(RefundStatus.FAILED);
			expect(retried.status).toBe(200);
			expect(resend).toHaveBeenCalledTimes(1);
			expect(
				(await kit.internalAdapter.findRefundById(refundId))
					?.provider_reference,
			).toBe("oc_retry");
		});

		test("a success Result after a failure Result settles the refund and posts the ledger once", async () => {
			const originator = `oc_${randomUUID()}`;
			const { intent, refundId } = await sentRefund(1_000, originator);
			await deliverResult(originator, 1);
			const failed = await kit.internalAdapter.findRefundById(refundId);

			const lateSuccess = await processDarajaCallback(
				context as never,
				reversalResult({
					originator,
					conversation: `AG_${originator}`,
					code: 0,
				}),
			);
			const [job] = jobs
				.splice(0)
				.filter((j) => j.data.type === "refund_result");
			await Promise.all(
				Array.from({ length: 12 }, () =>
					handleRefundResult(
						job!.data.data,
						context,
						kit.internalAdapter,
						kit.adapter,
						VERSION as never,
					),
				),
			);
			const refund = await kit.internalAdapter.findRefundById(refundId);
			const replacement = await create({
				payment_intent_id: intent.id,
				amount: 1_000,
			});

			expect(failed?.status).toBe(RefundStatus.FAILED);
			expect(lateSuccess).toMatchObject({ kind: "reversal", matched: true });
			expect(refund?.status).toBe(RefundStatus.SUCCEEDED);
			expect(refund?.last_error).toBeNull();
			expect(await refundLedgerRows(refundId)).toBe(2);
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
			expect(replacement.status).not.toBe(201);
		});

		test("a late success after a replacement refund settles and raises an error log", async () => {
			const intent = await seedSucceededIntent(1_000);
			const first = `oc_${randomUUID()}`;
			const firstId = await sendRefund(intent.id, 1_000, first);
			await deliverResult(first, 1);
			await confirmReversalFailed(first);
			const second = `oc_${randomUUID()}`;
			const secondId = await sendRefund(intent.id, 1_000, second);
			await deliverResult(second, 0);
			const error = vi.spyOn(context.logger, "error");

			await deliverResult(first, 0);

			expect((await kit.internalAdapter.findRefundById(firstId))?.status).toBe(
				RefundStatus.SUCCEEDED,
			);
			expect((await kit.internalAdapter.findRefundById(secondId))?.status).toBe(
				RefundStatus.SUCCEEDED,
			);
			expect(await refundLedgerRows(firstId)).toBe(2);
			expect(error).toHaveBeenCalledWith(
				expect.any(Error),
				expect.objectContaining({
					details: expect.objectContaining({
						operation: "refund_late_success",
					}),
				}),
			);
		});

		test.each([
			["Completed", RefundStatus.SUCCEEDED, 2],
			["Declined", RefundStatus.FAILED, 0],
			["Pending Authorized", RefundStatus.PROCESSING, 0],
		] as const)(
			"a sweep status Result with TransactionStatus %s resolves the stale refund",
			async (transactionStatus, refundStatus, ledgerRows) => {
				const originator = `oc_${randomUUID()}`;
				const query = `oc_query_${randomUUID()}`;
				const { refundId } = await sentRefund(1_000, originator);
				const redis = {
					get: async (key: string) =>
						key === issuedTransactionStatusQueryKey(query)
							? { original_conversation_id: originator }
							: null,
					set: async () => "OK",
				};

				const outcome = await processDarajaCallback(
					{ ...context, options: { ...context.options, redis } } as never,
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
									{ Key: "TransactionStatus", Value: transactionStatus },
									{ Key: "Amount", Value: "10" },
								],
							},
						},
					},
				);
				await runResultJobs();
				const refund = await kit.internalAdapter.findRefundById(refundId);

				expect(outcome).toMatchObject({
					kind: "transaction_status",
					matched: true,
					refund_id: refundId,
				});
				expect(refund?.status).toBe(refundStatus);
				expect(await refundLedgerRows(refundId)).toBe(ledgerRows);
				expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
			},
		);

		test("a queue error after POST /refunds/:id/process leaves the refund retryable and cancelable", async () => {
			const intent = await seedSucceededIntent(1_000);
			const refund = await create({
				payment_intent_id: intent.id,
				amount: 1_000,
			});

			failEnqueue = true;
			const firstProcess = await process(refund.body!.id);
			failEnqueue = false;
			const afterError = await kit.internalAdapter.findRefundById(
				refund.body!.id,
			);
			const retry = await process(refund.body!.id);

			const other = await seedSucceededIntent(1_000);
			const second = await create({
				payment_intent_id: other.id,
				amount: 1_000,
			});
			failEnqueue = true;
			await process(second.body!.id);
			failEnqueue = false;
			const canceled = await cancel(second.body!.id);

			expect(firstProcess.status).toBe(500);
			expect(afterError?.status).toBe(RefundStatus.FAILED);
			expect(afterError?.last_error).toMatchObject({
				code: "refund_initiation_failed",
			});
			expect(retry.status).toBe(200);
			expect(canceled.status).toBe(200);
			expect(
				jobs.filter((job) => job.data.type === "refund_initiation"),
			).toHaveLength(1);
		});

		test("retrying a FAILED refund queues its initiation under a new job id", async () => {
			const originator = `oc_${randomUUID()}`;
			const { refundId } = await sentRefund(1_000, originator);
			await deliverResult(originator, 1);
			await confirmReversalFailed(originator);
			jobs.length = 0;

			const retry = await process(refundId);

			expect(retry.status).toBe(200);
			expect(jobs.map((job) => job.jobId)).toEqual([
				`refund-init-${refundId}-2`,
			]);
		});

		test("a refund refused after waiting for its receipt rolls back to FAILED when its retry cannot be queued", async () => {
			const seeded = await seedSucceededIntent(1_000);
			const intent = await kit.internalAdapter.findPaymentIntentById(seeded.id);
			const checkoutRequestId = intent!.provider_transaction_id!;
			await kit.internalAdapter.updatePaymentIntent(seeded.id, {
				provider_metadata: { checkout_request_id: checkoutRequestId },
			});
			const refund = await create({
				payment_intent_id: seeded.id,
				amount: 1_000,
			});
			const refundId = refund.body!.id;
			await process(refundId);
			await initiate(refundId);
			const waiting = await kit.internalAdapter.findRefundById(refundId);
			await kit.internalAdapter.updatePaymentIntent(seeded.id, {
				provider_metadata: {
					checkout_request_id: checkoutRequestId,
					provider_receipt_number: "RCPT_WAITED",
				},
			});
			stubReverse(async () => ({
				OriginatorConversationID: "",
				ConversationID: "",
				ResponseCode: "1",
				ResponseDescription: "Rejected",
			}));
			await initiate(refundId);
			const refused = await kit.internalAdapter.findRefundById(refundId);

			failEnqueue = true;
			const retry = await process(refundId);
			failEnqueue = false;
			const afterRetry = await kit.internalAdapter.findRefundById(refundId);

			expect(waiting?.provider_metadata).toMatchObject({
				awaiting_receipt: true,
			});
			expect(refused?.status).toBe(RefundStatus.FAILED);
			expect(retry.status).toBe(500);
			expect(afterRetry?.status).toBe(RefundStatus.FAILED);
		});

		const waitingForReceipt = async () => {
			const seeded = await seedSucceededIntent(1_000);
			const intent = await kit.internalAdapter.findPaymentIntentById(seeded.id);
			await kit.internalAdapter.updatePaymentIntent(seeded.id, {
				provider_metadata: {
					checkout_request_id: intent!.provider_transaction_id!,
				},
			});
			const refund = await create({
				payment_intent_id: seeded.id,
				amount: 1_000,
			});
			const refundId = refund.body!.id;
			await process(refundId);
			await initiate(refundId);
			return { intentId: seeded.id, refundId };
		};

		test("a refund retried after its receipt wait failed queues its next receipt lookup under a new job id", async () => {
			const { refundId } = await waitingForReceipt();
			await exhaust(refundId, new Error("connection terminated"));
			const exhausted = await kit.internalAdapter.findRefundById(refundId);

			const retry = await process(refundId);
			await initiate(refundId);

			expect(exhausted?.status).toBe(RefundStatus.FAILED);
			expect(retry.status).toBe(200);
			expect(jobs.map((job) => job.jobId)).toEqual([
				`refund-init-${refundId}`,
				`refund-init-${refundId}-receipt-1`,
				`refund-init-${refundId}-2`,
				`refund-init-${refundId}-receipt-2`,
			]);
		});

		test("a refund failed for a missing receipt rolls back to FAILED when its retry cannot be queued", async () => {
			const { intentId, refundId } = await waitingForReceipt();
			await kit.unguardedQuery(
				["payment_intents"],
				`update payment_intents set completed_at = now() - interval '49 hours' where id = $1`,
				[stripPrefix(intentId)],
			);
			await initiate(refundId);
			const failed = await kit.internalAdapter.findRefundById(refundId);

			failEnqueue = true;
			const retry = await process(refundId);
			failEnqueue = false;
			const afterRetry = await kit.internalAdapter.findRefundById(refundId);

			expect(failed?.status).toBe(RefundStatus.FAILED);
			expect(failed?.last_error).toMatchObject({
				code: "reversal_receipt_not_found",
			});
			expect(failed?.provider_metadata).toMatchObject({
				awaiting_receipt: true,
			});
			expect(retry.status).toBe(500);
			expect(afterRetry?.status).toBe(RefundStatus.FAILED);
			expect(afterRetry?.last_error).toMatchObject({
				code: "refund_initiation_failed",
			});
		});

		test("a refund failed by Result keeps its old reference when its retry cannot be queued and drops it once queued", async () => {
			const originator = `oc_${randomUUID()}`;
			const { refundId } = await sentRefund(1_000, originator);
			await deliverResult(originator, 1);
			await confirmReversalFailed(originator);

			failEnqueue = true;
			const blocked = await process(refundId);
			failEnqueue = false;
			const afterError = await kit.internalAdapter.findRefundById(refundId);
			const retry = await process(refundId);
			const retried = await kit.internalAdapter.findRefundById(refundId);

			expect(blocked.status).toBe(500);
			expect(afterError?.status).toBe(RefundStatus.FAILED);
			expect(afterError?.provider_reference).toBe(originator);
			expect(retry.status).toBe(200);
			expect(retried?.status).toBe(RefundStatus.PROCESSING);
			expect(retried?.provider_reference).toBeNull();
			expect(retried?.provider_metadata).not.toHaveProperty(
				"originator_conversation_id",
			);
			expect(retried?.provider_metadata).not.toHaveProperty("reversal_ack");
		});

		test("a PENDING refund failed after a lost queue reply is queued under a new job id", async () => {
			const intent = await seedSucceededIntent(1_000);
			const refund = await create({
				payment_intent_id: intent.id,
				amount: 1_000,
			});
			const refundId = refund.body!.id;

			loseEnqueueReply = true;
			const lost = await process(refundId);
			loseEnqueueReply = false;
			const afterLoss = await kit.internalAdapter.findRefundById(refundId);
			const retry = await process(refundId);

			expect(lost.status).toBe(500);
			expect(afterLoss?.status).toBe(RefundStatus.FAILED);
			expect(afterLoss?.last_error).toMatchObject({
				code: "refund_initiation_failed",
			});
			expect(retry.status).toBe(200);
			expect(jobs.map((job) => job.jobId)).toEqual([
				`refund-init-${refundId}`,
				`refund-init-${refundId}-2`,
			]);
		});

		test("never sends a reversal for a refund stored with an unknown outcome and no request marker", async () => {
			const { refundId } = await processedRefund(1_000);
			await kit.pool.query(
				`update refunds set provider_metadata = '{"initiation_outcome":"unknown"}' where id = $1`,
				[stripPrefix(refundId)],
			);
			const reverse = stubReverse(accepted("oc_legacy", "AG_legacy"));

			await initiate(refundId);
			await exhaust(refundId, new Error("connection terminated"));
			const refund = await kit.internalAdapter.findRefundById(refundId);

			expect(reverse).not.toHaveBeenCalled();
			expect(refund?.status).toBe(RefundStatus.PROCESSING);
		});

		const flagDuringRequest = (refundId: string) =>
			kit.pool.query(
				`update refunds set provider_metadata = coalesce(provider_metadata, '{}'::jsonb) || '{"reconciliation":{"pending":true,"reason":"reversal_reference_missing"}}'::jsonb where id = $1`,
				[stripPrefix(refundId)],
			);

		test("metadata written while the reversal request is in flight survives the acknowledgement", async () => {
			const { refundId } = await processedRefund(1_000);
			stubReverse(async () => {
				await flagDuringRequest(refundId);
				return accepted("oc_flight", "AG_flight")();
			});

			await initiate(refundId);
			const refund = await kit.internalAdapter.findRefundById(refundId);

			expect({
				reference: refund?.provider_reference,
				reconciliation: (refund?.provider_metadata as Record<string, unknown>)
					.reconciliation,
			}).toEqual({
				reference: "oc_flight",
				reconciliation: {
					pending: true,
					reason: "reversal_reference_missing",
				},
			});
		});

		test("metadata written while the reversal request is in flight survives an unanswered request", async () => {
			const { refundId } = await processedRefund(1_000);
			stubReverse(async () => {
				await flagDuringRequest(refundId);
				throw darajaError("500.003.1001", 503);
			});

			await initiate(refundId);
			const refund = await kit.internalAdapter.findRefundById(refundId);

			expect(refund?.provider_metadata).toMatchObject({
				initiation_outcome: "unknown",
				reconciliation: {
					pending: true,
					reason: "reversal_reference_missing",
				},
			});
		});

		const claimElsewhere = (refundId: string) =>
			kit.pool.query(
				`update refunds set provider_metadata = coalesce(provider_metadata, '{}'::jsonb) || jsonb_build_object('reversal_requested_at_ms', $2::bigint) where id = $1`,
				[stripPrefix(refundId), Date.now()],
			);

		test("a refund another job claims before it is failed for a missing transaction keeps its reversal request", async () => {
			const { refundId } = await processedRefund(1_000);
			const findIntent = kit.internalAdapter.findPaymentIntentById;
			vi.spyOn(
				kit.internalAdapter,
				"findPaymentIntentById",
			).mockImplementationOnce(async (id) => {
				const intent = await findIntent(id);
				await claimElsewhere(refundId);
				return intent && { ...intent, provider_transaction_id: null };
			});

			await initiate(refundId);
			const refund = await kit.internalAdapter.findRefundById(refundId);

			expect({
				status: refund?.status,
				requested: (refund?.provider_metadata as Record<string, unknown>)
					.reversal_requested_at_ms,
			}).toEqual({
				status: RefundStatus.PROCESSING,
				requested: expect.any(Number),
			});
		});

		test("metadata a sweeper writes while an exhausted initiation job records an unknown outcome survives", async () => {
			const { refundId } = await processedRefund(1_000);
			stubReverse(async () => {
				throw darajaError("500.003.1001", 503);
			});
			await initiate(refundId);
			let flagged = false;
			const flagOnce = async () => {
				if (flagged) return;
				flagged = true;
				await flagDuringRequest(refundId);
			};
			const findRefund = kit.internalAdapter.findRefundById;
			const lockRefund = kit.internalAdapter.lockRefund;
			vi.spyOn(kit.internalAdapter, "findRefundById").mockImplementation(
				async (id) => {
					const refund = await findRefund(id);
					await flagOnce();
					return refund;
				},
			);
			vi.spyOn(kit.internalAdapter, "lockRefund").mockImplementation(
				async (id) => {
					await flagOnce();
					return lockRefund(id);
				},
			);

			await exhaust(refundId, darajaError("500.003.1001", 503));
			vi.restoreAllMocks();
			const refund = await kit.internalAdapter.findRefundById(refundId);

			expect(refund?.provider_metadata).toMatchObject({
				initiation_outcome: "unknown",
				reconciliation: {
					pending: true,
					reason: "reversal_reference_missing",
				},
			});
		});

		test("an exhausted initiation job leaves an acknowledged reversal untouched", async () => {
			const originator = `oc_${randomUUID()}`;
			const { refundId } = await sentRefund(1_000, originator);

			await exhaust(refundId, new Error("connection terminated"));
			const refund = await kit.internalAdapter.findRefundById(refundId);

			expect({
				status: refund?.status,
				reference: refund?.provider_reference,
				error: refund?.last_error,
			}).toEqual({
				status: RefundStatus.PROCESSING,
				reference: originator,
				error: null,
			});
		});
		const failedThenReplacement = async () => {
			const intent = await seedSucceededIntent(1_000);
			const a = `oc_${randomUUID()}`;
			const aId = await sendRefund(intent.id, 1_000, a);
			await deliverResult(a, 1);
			await confirmReversalFailed(a);
			const b = `oc_${randomUUID()}`;
			const bId = await sendRefund(intent.id, 1_000, b);
			return { intent, a, aId, b, bId };
		};

		const settlementRows = async (...refundIds: string[]) => {
			let rows = 0;
			for (const id of refundIds) rows += await refundLedgerRows(id);
			return rows;
		};

		const claimHeldByFailedRefund = async (refundId: string) => {
			await kit.pool.query(
				"update refunds set provider_metadata = provider_metadata - 'reversal_failure_confirmed_at_ms' where id = $1",
				[stripPrefix(refundId)],
			);
		};

		const flaggedPair = async () => {
			const pair = await failedThenReplacement();
			await claimHeldByFailedRefund(pair.aId);
			await deliverResult(pair.b, "R000001");
			return pair;
		};

		const errorCode = (refund: { last_error: unknown } | null | undefined) =>
			(refund?.last_error as { code?: string } | null)?.code;

		const statusOf = async (refundId: string) =>
			(await kit.internalAdapter.findRefundById(refundId))?.status;

		test("B's R000001 settles B after A failed and A's failure was confirmed; A's late success then settles nothing and keeps I12", async () => {
			const { a, aId, b, bId } = await failedThenReplacement();

			await deliverResult(b, "R000001");
			await deliverResult(a, 0);

			expect(await statusOf(bId)).toBe(RefundStatus.SUCCEEDED);
			expect(await statusOf(aId)).toBe(RefundStatus.FAILED);
			expect(errorCode(await kit.internalAdapter.findRefundById(aId))).toBe(
				"reversal_claimed_by_another_refund",
			);
			expect(await refundLedgerRows(bId)).toBe(2);
			expect(await refundLedgerRows(aId)).toBe(0);
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});

		test("A's late success settles A after A failed and A's failure was confirmed; B's R000001 then fails B and keeps I12", async () => {
			const { a, aId, b, bId } = await failedThenReplacement();

			await deliverResult(a, 0);
			await deliverResult(b, "R000001");

			expect(await statusOf(aId)).toBe(RefundStatus.SUCCEEDED);
			expect(await statusOf(bId)).toBe(RefundStatus.FAILED);
			expect(await refundLedgerRows(aId)).toBe(2);
			expect(await refundLedgerRows(bId)).toBe(0);
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});

		test.each([1, 2, 3, 4, 5, 6])(
			"A's late success and B's R000001 delivered concurrently post exactly one settlement (run %s)",
			async () => {
				const { a, aId, b, bId } = await failedThenReplacement();
				for (const [originator, code] of [
					[a, 0],
					[b, "R000001"],
				] as const) {
					await processDarajaCallback(
						context as never,
						reversalResult({
							originator,
							conversation: `AG_${originator}`,
							code,
							transactionId: `RVS_${originator}`,
						}),
					);
				}
				const pending = jobs
					.splice(0)
					.filter((job) => job.data.type === "refund_result");

				await Promise.all(
					pending.map((job) =>
						handleRefundResult(
							job.data.data,
							context,
							kit.internalAdapter,
							kit.adapter,
							VERSION as never,
						),
					),
				);

				expect(pending).toHaveLength(2);
				expect(await settlementRows(aId, bId)).toBe(2);
				expect(
					[await statusOf(aId), await statusOf(bId)].filter(
						(status) => status === RefundStatus.SUCCEEDED,
					),
				).toHaveLength(1);
				expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
			},
		);

		test("R000001 for a refund while an earlier FAILED refund still holds the reversal flags it and leaves it PROCESSING", async () => {
			const { aId, bId } = await flaggedPair();

			const a = await kit.internalAdapter.findRefundById(aId);
			const b = await kit.internalAdapter.findRefundById(bId);

			expect(a?.status).toBe(RefundStatus.FAILED);
			expect(b?.status).toBe(RefundStatus.PROCESSING);
			expect(errorCode(b)).toBe("reversal_claimed_by_another_refund");
			expect(b?.provider_metadata).toMatchObject({
				conflicting_refund_id: aId,
				reconciliation: {
					pending: true,
					reason: "reversal_claimed_by_another_refund",
				},
			});
			expect(await settlementRows(aId, bId)).toBe(0);
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});

		test("a flagged refund fails when the refund that owns the reversal settles, and the owner posts one settlement", async () => {
			const { a, aId, bId } = await flaggedPair();

			await deliverResult(a, 0);

			const refundB = await kit.internalAdapter.findRefundById(bId);
			expect(await statusOf(aId)).toBe(RefundStatus.SUCCEEDED);
			expect(refundB?.status).toBe(RefundStatus.FAILED);
			expect(errorCode(refundB)).toBe("reversal_settled_by_another_refund");
			expect(refundB?.provider_metadata).toMatchObject({
				reconciliation: { pending: false, settled_refund_id: aId },
			});
			expect(await refundLedgerRows(aId)).toBe(2);
			expect(await refundLedgerRows(bId)).toBe(0);
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});

		test("a flagged refund is canceled through the cancel route, and A's late success then settles A alone", async () => {
			const { a, aId, bId } = await flaggedPair();

			const canceled = await cancel(bId);
			await deliverResult(a, 0);

			expect(canceled.status).toBe(200);
			expect(await statusOf(bId)).toBe(RefundStatus.CANCELED);
			expect(await statusOf(aId)).toBe(RefundStatus.SUCCEEDED);
			expect(await refundLedgerRows(aId)).toBe(2);
			expect(await refundLedgerRows(bId)).toBe(0);
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		});

		test("an acknowledged PROCESSING refund that nothing flagged cannot be canceled", async () => {
			const { refundId } = await sentRefund(1_000, `oc_${randomUUID()}`);

			const refused = await cancel(refundId);

			expect(refused.status).toBe(409);
			expect(refused.body).toBeNull();
			expect(await statusOf(refundId)).toBe(RefundStatus.PROCESSING);
		});

		test("a refund A's settlement failed is canceled like any FAILED refund and gives its amount back", async () => {
			const { a, intent, bId } = await flaggedPair();
			await deliverResult(a, 0);

			const canceled = await cancel(bId);

			expect(canceled.status).toBe(200);
			expect(await statusOf(bId)).toBe(RefundStatus.CANCELED);
			expect(
				await kit.internalAdapter.sumRefundAmountByPaymentIntent(intent.id, [
					RefundStatus.SUCCEEDED,
				]),
			).toBe(1_000);
		});

		test("the status sweep keeps the flag, its conflicting refund and its error on a flagged refund", async () => {
			const { aId, bId } = await flaggedPair();

			const marked = await markReversalResultNotReceived(
				kit.adapter,
				kit.internalAdapter,
				bId,
				true,
			);

			const b = await kit.internalAdapter.findRefundById(bId);
			expect(marked).toBe(true);
			expect(b?.status).toBe(RefundStatus.PROCESSING);
			expect(errorCode(b)).toBe("reversal_claimed_by_another_refund");
			expect(b?.provider_metadata).toMatchObject({
				conflicting_refund_id: aId,
				reconciliation: {
					pending: true,
					reason: "reversal_claimed_by_another_refund",
					status_query_initiated: true,
				},
			});
		});

		test.each([1, 2, 3, 4, 5])(
			"a sweep write racing the R000001 flag never erases the flag (run %s)",
			async () => {
				const { aId, b, bId } = await failedThenReplacement();
				await claimHeldByFailedRefund(aId);
				await processDarajaCallback(
					context as never,
					reversalResult({
						originator: b,
						conversation: `AG_${b}`,
						code: "R000001",
						transactionId: `RVS_${b}`,
					}),
				);
				const [job] = jobs
					.splice(0)
					.filter((queued) => queued.data.type === "refund_result");

				await Promise.all([
					handleRefundResult(
						job!.data.data,
						context,
						kit.internalAdapter,
						kit.adapter,
						VERSION as never,
					),
					markReversalResultNotReceived(
						kit.adapter,
						kit.internalAdapter,
						bId,
						true,
					),
					markReversalResultNotReceived(
						kit.adapter,
						kit.internalAdapter,
						bId,
						false,
					),
				]);

				const refundB = await kit.internalAdapter.findRefundById(bId);
				expect(refundB?.status).toBe(RefundStatus.PROCESSING);
				expect(errorCode(refundB)).toBe("reversal_claimed_by_another_refund");
				expect(refundB?.provider_metadata).toMatchObject({
					conflicting_refund_id: aId,
					reconciliation: {
						pending: true,
						reason: "reversal_claimed_by_another_refund",
					},
				});
			},
		);

		test("an immediate M-PESA refusal clears the reversal request marker and leaves the refund retryable", async () => {
			const { refundId } = await processedRefund(1_000);
			stubReverse(async () => {
				throw darajaError("400.002.02", 400);
			});

			await initiate(refundId).catch(() => {});

			const refund = await kit.internalAdapter.findRefundById(refundId);
			expect(refund?.provider_metadata).not.toHaveProperty(
				"reversal_requested_at_ms",
			);
			expect(refund?.status).toBe(RefundStatus.PROCESSING);
			expect(errorCode(refund)).toBe("invalid_phone_number");
			const resend = stubReverse(accepted("oc_after_refusal", "AG_after"));
			await initiate(refundId);
			expect(resend).toHaveBeenCalledTimes(1);
		});

		test("a reversal request M-PESA answers with a refusal code fails the refund and clears the request marker", async () => {
			const { refundId } = await processedRefund(1_000);
			stubReverse(async () => ({
				OriginatorConversationID: "",
				ConversationID: "",
				ResponseCode: "1",
				ResponseDescription: "Rejected",
			}));

			await initiate(refundId);

			const refund = await kit.internalAdapter.findRefundById(refundId);
			expect(refund?.status).toBe(RefundStatus.FAILED);
			expect(errorCode(refund)).toBe("reversal_not_accepted");
			expect(refund?.provider_metadata).not.toHaveProperty(
				"reversal_requested_at_ms",
			);
			expect(refund?.provider_metadata).toHaveProperty("reversal_ack");
		});
	},
);
