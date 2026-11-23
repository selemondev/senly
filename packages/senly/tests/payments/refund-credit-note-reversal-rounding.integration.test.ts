import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import {
	AuditActor,
	CreditNoteOutcome,
	Currency,
	PaymentIntentStatus,
	PaymentProviders,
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
	setDefaultTimeout,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { createRefund, processRefund } from "@/core/api/routes/refunds/index";
import { createCreditNote } from "@/core/credit-notes/credit-notes";
import { stripPrefix } from "@/core/db/utils";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import { paymentCapturedPosting } from "@/core/ledger/postings";
import type { ReversalRequest } from "@/core/providers/daraja/types";
import { handleRefundInitiation } from "@/core/queue/workers/worker";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import {
	createPassThroughBreakers,
	stubDarajaReversal,
} from "@/test-support/daraja";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { KES_MPESA } from "@/test-support/ledger-network";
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
// SAFETY: the routes only call the rate limiter middleware slots.
const rateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

const call = async (operation: () => Promise<unknown>) => {
	try {
		const response = (await operation()) as Response;
		return {
			status: response.status,
			body: (await response.json()) as { id: string; amount: number },
		};
	} catch (error) {
		const cause = error instanceof EndpointError ? error.cause : error;
		throw cause instanceof ApiError
			? new Error(`${cause.errorCode}: ${cause.message}`)
			: cause;
	}
};

describe.skipIf(skip !== null)(
	"refund after a balance credit note (real PostgreSQL)",
	() => {
		setDefaultTimeout(120_000);
		let kit: TestDatabase;
		let context: PaymentContext;

		beforeAll(async () => {
			stubDarajaCollectEnv();
			vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "credential");
			kit = await createTestDatabase();
			// SAFETY: the refund routes and workers read only these context fields.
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
					payment: { add: async (name: string) => ({ id: name }) },
				},
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "refund-rounding",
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
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		test("a refund after a balance credit note never returns more than the customer paid", async () => {
			const phone = "+254700400001";
			const customer = await kit.internalAdapter.createCustomer({
				email: `rounding-${randomUUID()}@example.com`,
				first_name: "Chebet",
				phone_number: phone,
			});
			const invoiceId = randomUUID();
			await kit.pool.query(
				`insert into invoices
				   (id, number, customer_id, status, subtotal, total, amount_due,
				    amount_paid, finalized_at, paid_at, updated_at)
				 values ($1, 'INV-RND-1', $2, 'PAID', 1000, 1000, 0, 1000, now(), now(), now())`,
				[invoiceId, stripPrefix(customer.id)],
			);
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 1_000,
				currency: Currency.KES,
				phone_number: phone,
				customer_id: customer.id,
				provider: PaymentProviders.DARAJA,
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
			await kit.pool.query(
				"update invoices set payment_intent_id = $2 where id = $1",
				[invoiceId, stripPrefix(intent.id)],
			);
			await postLedgerGroup(
				kit.adapter,
				paymentCapturedPosting({
					...KES_MPESA,
					amount: 1_000,
					sourceId: stripPrefix(intent.id),
				}),
			);
			await createCreditNote(
				kit.internalAdapter,
				kit.adapter,
				{
					invoice_id: invoiceId,
					outcome: CreditNoteOutcome.CUSTOMER_BALANCE,
					amount: 350,
				} as never,
				{ apiVersion: VERSION, audit: { actor_type: AuditActor.API } },
			);

			const refund = await call(() =>
				(createRefund(rateLimiters) as DirectEndpoint)({
					body: { payment_intent_id: intent.id },
					context,
					request: new Request("https://merchant.example.com", {
						method: "POST",
						headers: { "idempotency-key": randomUUID() },
					}),
					asResponse: true,
				}),
			);
			await call(() =>
				(processRefund(rateLimiters) as DirectEndpoint)({
					body: {},
					params: { id: refund.body.id },
					context,
					request: new Request("https://merchant.example.com", {
						method: "POST",
					}),
					asResponse: true,
				}),
			);
			const reverse = vi.fn(async (_input: ReversalRequest) => ({
				OriginatorConversationID: "oc_rounding",
				ConversationID: "AG_rounding",
				ResponseCode: "0",
				ResponseDescription: "Accept the service request successfully.",
			}));
			stubDarajaReversal(paymentRegistry, reverse);
			await handleRefundInitiation(
				{
					refund_id: refund.body.id,
					provider: PaymentProviders.DARAJA,
					provider_account_id: "600000",
				},
				context,
				kit.internalAdapter,
				kit.adapter,
				VERSION as never,
				createPassThroughBreakers(),
				{} as never,
			);
			const reversedMinorUnits = reverse.mock.calls[0]![0].amount;
			const balance = Number(
				(await kit.internalAdapter.findCustomerById(customer.id))?.balance,
			);

			expect(refund.body.amount).toBe(650);
			expect({
				balance,
				reversedMinorUnits,
				returned: balance + reversedMinorUnits,
			}).toEqual({
				balance: 350,
				reversedMinorUnits: expect.any(Number),
				returned: expect.toSatisfy((value: number) => value <= 1_000),
			});
		});
	},
);
