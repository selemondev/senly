import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import {
	CreditNoteOutcome,
	Currency,
	PaymentIntentStatus,
} from "@senly/shared";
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
import { createCreditNote } from "@/core/api/routes/credit-notes/index";
import { createRefund } from "@/core/api/routes/refunds/index";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import type {
	DirectEndpoint,
	DirectEndpointInput,
} from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const VERSION = "2026-11-26";
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

type SettleResult = { status: number; code: string | null };

const settle = async (
	endpoint: DirectEndpoint,
	input: DirectEndpointInput,
): Promise<SettleResult> => {
	try {
		const response = await endpoint(input);
		if (!(response instanceof Response)) {
			throw new Error("Expected a Response from asResponse: true");
		}
		return { status: response.status, code: null };
	} catch (error) {
		const cause = error instanceof EndpointError ? error.cause : error;
		return cause instanceof ApiError
			? { status: Number(cause.statusCode), code: cause.errorCode }
			: { status: 500, code: String(cause) };
	}
};

describe.skipIf(skip !== null)(
	"credit note refunds beside an in-flight refund (real PostgreSQL)",
	() => {
		setDefaultTimeout(120_000);
		let kit: TestDatabase;
		let context: PaymentContext;

		beforeAll(async () => {
			stubDarajaCollectEnv();
			vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "credential");
			kit = await createTestDatabase();
			context = {
				...partialFake<PaymentContext & { requestId: string }>({
					options: {
						version: VERSION,
						redis: { get: async () => null, set: async () => {} },
					},
					version: VERSION,
					appName: "test",
					baseURL: "https://merchant.example.com",
					tunnelURL: "",
					internalQueues: {
						payment: { add: async (name: string) => ({ id: name }) },
					},
					runtimeEvents: { emit: <T>(value: T) => value },
					requestId: "credit-note-in-flight",
					plugins: [],
					pluginEvents: {},
					logger: {
						info: () => {},
						warn: () => {},
						error: () => {},
					},
				}),
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				paymentRegistry: createTestPaymentRegistry(),
			};
		}, 180_000);

		afterAll(async () => {
			vi.unstubAllEnvs();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		test("a REFUND credit note on a payment with a pending refund answers 409, not 500", async () => {
			const phone = "+254700500001";
			const customer = await kit.internalAdapter.createCustomer({
				email: `in-flight-${randomUUID()}@example.com`,
				first_name: "Mutua",
				phone_number: phone,
			});
			const invoiceId = randomUUID();
			await kit.pool.query(
				`insert into invoices
				   (currency, id, number, customer_id, status, subtotal, total, amount_due,
				    amount_paid, finalized_at, paid_at, updated_at)
				 values ('KES', $1, 'INV-FLT-1', $2, 'PAID', 2000, 2000, 0, 2000, now(), now(), now())`,
				[invoiceId, stripPrefix(customer.id)],
			);
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 2_000,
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
			await kit.pool.query(
				"update invoices set payment_intent_id = $2 where id = $1",
				[invoiceId, stripPrefix(intent.id)],
			);
			// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
			const createRefundRoute = createRefund(rateLimiters) as DirectEndpoint;
			const pending = await settle(createRefundRoute, {
				body: { payment_intent_id: intent.id, amount: 500 },
				context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
					headers: { "idempotency-key": randomUUID() },
				}),
				asResponse: true,
			});

			// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
			const createCreditNoteRoute = createCreditNote(
				rateLimiters,
			) as DirectEndpoint;
			const creditNote = await settle(createCreditNoteRoute, {
				body: {
					invoice_id: addPrefix("invoices", invoiceId),
					outcome: CreditNoteOutcome.REFUND,
					amount: 500,
				},
				context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
					headers: { "idempotency-key": randomUUID() },
				}),
				asResponse: true,
			});

			expect(pending.status).toBe(201);
			expect(creditNote.status).toBe(409);
		});
	},
);
