import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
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
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import { paymentCapturedPosting } from "@/core/ledger/postings";
import { paymentRegistry } from "@/core/payments/registry";
import { DarajaProviderError } from "@/core/providers/daraja/client";
import { processDarajaCallback } from "@/core/providers/daraja/process";
import {
	handleRefundInitiation,
	handleRefundResult,
	markRefundInitiationExhausted,
} from "@/core/queue/workers/worker";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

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

type DirectEndpoint = (input: Record<string, unknown>) => Promise<unknown>;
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
		const jobs: Array<{ name: string; data: { type: string; data: never } }> =
			[];

		beforeAll(async () => {
			kit = await createTestDatabase();
			context = {
				options: { version: VERSION },
				version: VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: {
					payment: {
						add: async (name: string, data: never) => {
							jobs.push({ name, data });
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
			} as unknown as PaymentContext;
		}, 180_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			jobs.length = 0;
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

		const seedSucceededIntent = async (amount: number) => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `refund-${randomUUID()}@example.com`,
				first_name: "Wanjiru",
				phone_number: "+254700000002",
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount,
				currency: Currency.KES,
				phone_number: "+254700000002",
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

		const stubReverse = (
			impl: (input: { amount: number }) => Promise<unknown>,
		) => {
			const reverse = vi.fn(impl);
			vi.spyOn(paymentRegistry, "assertSupports").mockReturnValue({
				reverse,
			} as never);
			return reverse;
		};

		const accepted =
			(originator: string, conversation: string) => async () => ({
				accepted: true,
				originatorConversationId: originator,
				conversationId: conversation,
				raw: { ResponseCode: "0" },
			});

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
				VERSION as never,
				{
					darajaFn: { fire: async (fn: () => Promise<unknown>) => fn() },
				} as never,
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
						key.endsWith(query)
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
	},
);
