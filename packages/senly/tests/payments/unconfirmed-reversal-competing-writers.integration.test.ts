import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import {
	CreditNoteOutcome,
	Currency,
	PaymentIntentStatus,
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
import { createCreditNote } from "@/core/api/routes/credit-notes/index";
import { createRefund, processRefund } from "@/core/api/routes/refunds/index";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import { paymentCapturedPosting } from "@/core/ledger/postings";
import { recordExternalReversal } from "@/core/payments/external-reversal";
import { processDarajaCallback } from "@/core/providers/daraja/process";
import { issuedTransactionStatusQueryKey } from "@/core/providers/daraja/status-query";
import type { DarajaClient } from "@/core/providers/daraja/types";
import {
	handleRefundInitiation,
	handleRefundResult,
} from "@/core/queue/workers/refunds";
import type { PaymentContext } from "@/core/types/context";
import type { PaymentJobData } from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import {
	createPassThroughBreakers,
	stubDarajaReversal,
	testDarajaAdapterFor,
} from "@/test-support/daraja";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import type {
	DirectEndpoint,
	DirectEndpointInput,
} from "@/test-support/direct-endpoint";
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
const VERSION = "2026-11-26";
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

type Outcome = {
	status: number;
	code: string | null;
	body: { id: string } | null;
};

const settle = async (operation: () => Promise<Response>): Promise<Outcome> => {
	try {
		const response = await operation();
		// SAFETY: refund, credit-note, and reversal responses return JSON containing an id string.
		const body = (await response.json()) as { id: string };
		return {
			status: response.status,
			code: null,
			body,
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
	"competing writers while a reversal failure is unconfirmed (real PostgreSQL)",
	() => {
		setDefaultTimeout(120_000);
		let kit: TestDatabase;
		let context: PaymentContext;
		const jobs: Array<{ data: PaymentJobData }> = [];

		beforeAll(async () => {
			stubDarajaCollectEnv();
			vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "credential");
			kit = await createTestDatabase();
			context = partialFake<PaymentContext & { requestId: string }>({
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
				requestId: "unconfirmed-reversal-writers",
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
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		// SAFETY: better-call endpoints accept DirectEndpointInput when invoked directly with asResponse: true.
		const createRefundRoute = createRefund(rateLimiters) as DirectEndpoint;
		// SAFETY: better-call endpoints accept DirectEndpointInput when invoked directly with asResponse: true.
		const processRefundRoute = processRefund(rateLimiters) as DirectEndpoint;
		// SAFETY: better-call endpoints accept DirectEndpointInput when invoked directly with asResponse: true.
		const createCreditNoteRoute = createCreditNote(
			rateLimiters,
		) as DirectEndpoint;

		const callAsResponse = async (
			endpoint: DirectEndpoint,
			input: DirectEndpointInput,
		): Promise<Response> => {
			// SAFETY: passing asResponse: true makes better-call return a Web Response.
			return (await endpoint({ ...input, asResponse: true })) as Response;
		};

		const create = (body: { payment_intent_id: string; amount: number }) =>
			settle(() =>
				callAsResponse(createRefundRoute, {
					body,
					context,
					request: new Request("https://merchant.example.com", {
						method: "POST",
						headers: { "idempotency-key": randomUUID() },
					}),
				}),
			);

		const process = (refundId: string) =>
			settle(() =>
				callAsResponse(processRefundRoute, {
					body: {},
					params: { id: refundId },
					context,
					request: new Request("https://merchant.example.com", {
						method: "POST",
					}),
				}),
			);

		const seedSucceededIntent = async (amount: number, invoiceId?: string) => {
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
				invoice_id: invoiceId,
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
				testDarajaAdapterFor({}),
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
			await processDarajaCallback(
				{
					...context,
					options: {
						...context.options,
						redis: partialFake<PaymentContext["options"]["redis"]>({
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
		};

		const failUnconfirmed = async (amount: number, invoiceId?: string) => {
			acceptReversals();
			const intent = await seedSucceededIntent(amount, invoiceId);
			if (invoiceId) {
				await kit.pool.query(
					"update invoices set payment_intent_id = $2 where id = $1",
					[stripPrefix(invoiceId), stripPrefix(intent.id)],
				);
			}
			const refund = await create({
				payment_intent_id: intent.id,
				amount,
			});
			await process(refund.body!.id);
			await initiate(refund.body!.id);
			await deliverFailedResult(refund.body!.id);
			return { intent, refundId: refund.body!.id };
		};

		const writer = { apiVersion: VERSION, requestId: "external-writer" };

		const externalReversal = (
			intentId: string,
			reference: string,
			amount?: number,
		) =>
			settle(async () => {
				await recordExternalReversal(
					kit.internalAdapter,
					kit.adapter,
					{ paymentIntentId: intentId, providerReference: reference, amount },
					writer,
				);
				return Response.json({ id: reference });
			});

		const reversalRefunds = async (intentId: string) =>
			(await kit.internalAdapter.findRefundsByPaymentIntent(intentId)).filter(
				(refund) => refund.reason === "EXTERNAL_REVERSAL",
			);

		test("an external reversal of the whole payment is refused while an earlier refund's failed reversal is unconfirmed", async () => {
			const { intent } = await failUnconfirmed(1_000);

			const reversal = await externalReversal(intent.id, "RVS_EXT_FULL");

			expect(reversal.status).toBe(409);
			expect(reversal.code).toBe("REFUND_AMOUNT_EXCEEDS_PAYMENT");
			expect(await reversalRefunds(intent.id)).toEqual([]);
		});

		test("an external reversal only fits in the amount the unconfirmed refund does not hold", async () => {
			acceptReversals();
			const intent = await seedSucceededIntent(2_000);
			const first = await create({
				payment_intent_id: intent.id,
				amount: 1_000,
			});
			await process(first.body!.id);
			await initiate(first.body!.id);
			await deliverFailedResult(first.body!.id);

			const tooLarge = await externalReversal(
				intent.id,
				"RVS_EXT_TOO_BIG",
				1_500,
			);
			const fits = await externalReversal(intent.id, "RVS_EXT_FITS", 1_000);

			expect(tooLarge.code).toBe("REFUND_AMOUNT_EXCEEDS_PAYMENT");
			expect(fits.status).toBe(200);
			expect(
				(await reversalRefunds(intent.id)).map((refund) => refund.amount),
			).toEqual([1_000]);
		});

		test("an external reversal is recorded once M-PESA confirms the earlier reversal failed", async () => {
			const { intent, refundId } = await failUnconfirmed(1_000);
			await confirmFailedByStatusQuery(refundId);

			const reversal = await externalReversal(intent.id, "RVS_EXT_AFTER");

			expect(reversal.status).toBe(200);
			expect(
				(await reversalRefunds(intent.id)).map((refund) => refund.amount),
			).toEqual([1_000]);
		});

		const seedPaidInvoice = async (amount: number) => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `invoice-${randomUUID()}@example.com`,
				first_name: "Mutua",
				phone_number: "+254700500002",
			});
			const invoiceId = randomUUID();
			await kit.pool.query(
				`insert into invoices
				   (currency, id, number, customer_id, status, subtotal, total, amount_due,
				    amount_paid, finalized_at, paid_at, updated_at)
				 values ('KES', $1, $2, $3, 'PAID', $4, $4, 0, $4, now(), now(), now())`,
				[
					invoiceId,
					`INV-UNC-${invoiceId.slice(0, 6)}`,
					stripPrefix(customer.id),
					amount,
				],
			);
			return addPrefix("invoices", invoiceId);
		};

		const creditNoteRefund = (invoiceId: string, amount: number) =>
			settle(() =>
				callAsResponse(createCreditNoteRoute, {
					body: {
						invoice_id: invoiceId,
						outcome: CreditNoteOutcome.REFUND,
						amount,
					},
					context,
					request: new Request("https://merchant.example.com", {
						method: "POST",
						headers: { "idempotency-key": randomUUID() },
					}),
				}),
			);

		test("a REFUND credit note for the paid amount is refused while an earlier refund's failed reversal is unconfirmed", async () => {
			const invoiceId = await seedPaidInvoice(1_000);
			const { intent } = await failUnconfirmed(1_000, invoiceId);

			const creditNote = await creditNoteRefund(invoiceId, 1_000);

			expect(creditNote.status).toBe(409);
			expect(creditNote.code).toBe("CREDIT_NOTE_AMOUNT_EXCEEDS_INVOICE");
			const refunds = await kit.internalAdapter.findRefundsByPaymentIntent(
				intent.id,
			);
			expect(refunds).toHaveLength(1);
		});

		test("a REFUND credit note creates its refund once M-PESA confirms the earlier reversal failed", async () => {
			const invoiceId = await seedPaidInvoice(1_000);
			const { intent, refundId } = await failUnconfirmed(1_000, invoiceId);
			await confirmFailedByStatusQuery(refundId);

			const creditNote = await creditNoteRefund(invoiceId, 1_000);

			expect(creditNote.status).toBe(201);
			const refunds = await kit.internalAdapter.findRefundsByPaymentIntent(
				intent.id,
			);
			expect(
				refunds.map((refund) => [refund.status, refund.amount]).sort(),
			).toEqual([
				[RefundStatus.FAILED, 1_000],
				[RefundStatus.PENDING, 1_000],
			]);
		});
	},
);
