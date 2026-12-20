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

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { createRefund, processRefund } from "@/core/api/routes/refunds/index";
import { stripPrefix } from "@/core/db/utils";
import {
	handleRefundInitiation,
	handleRefundResult,
} from "@/core/queue/workers/refunds";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const paymentRegistry = createTestPaymentRegistry();

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

type RefundBody = { id: string; amount: number; status: string };

const expectApiError = async <T>(
	operation: () => Promise<T>,
): Promise<ApiError> => {
	try {
		await operation();
	} catch (error) {
		const cause = error instanceof EndpointError ? error.cause : error;
		expect(cause).toBeInstanceOf(ApiError);
		if (!(cause instanceof ApiError)) {
			throw new Error("Expected ApiError");
		}
		return cause;
	}
	throw new Error("Expected ApiError");
};

describe.skipIf(skip !== null)(
	"refunds without Daraja initiator credentials (real PostgreSQL)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let context: PaymentContext;
		const enqueuedJobs: Array<{ name: string; data: unknown }> = [];

		beforeAll(async () => {
			kit = await createTestDatabase();
			context = partialFake<PaymentContext & { requestId: string }>({
				options: {
					version: "2026-11-26",
					redis: { get: async () => null, set: async () => {} },
				},
				version: "2026-11-26",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: {
					payment: {
						// STRUCTURAL: captures arbitrary BullMQ job payloads queued by the refund route.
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
					info: () => {},
					warn: () => {},
					error: () => {},
				},
				paymentRegistry,
			});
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
			vi.unstubAllEnvs();
		});

		const create = async (
			body: { payment_intent_id: string; amount: number },
			key = randomUUID(),
		): Promise<{ status: number; body: RefundBody }> => {
			// SAFETY: better-call endpoints are callable directly with request parts and context.
			const createRefundEndpoint = createRefund(rateLimiters) as DirectEndpoint;
			// SAFETY: passing asResponse: true makes better-call return a Response.
			const response = (await createRefundEndpoint({
				body,
				context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
					headers: { "idempotency-key": key },
				}),
				asResponse: true,
			})) as Response;
			// SAFETY: successful createRefund responses serialize as RefundBody JSON.
			const parsed = (await response.json()) as RefundBody;
			return {
				status: response.status,
				body: parsed,
			};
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
					provider: "DARAJA",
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

		const setInitiator = (
			name: string,
			credential: string,
			password: string,
		) => {
			stubDarajaCollectEnv();
			vi.stubEnv("DARAJA_INITIATOR_NAME", name);
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", credential);
			vi.stubEnv("DARAJA_INITIATOR_PASSWORD", password);
		};

		const rowCounts = async () => {
			const refunds = await kit.pool.query<{ n: string }>(
				"select count(*)::text as n from refunds",
			);
			const entries = await kit.pool.query<{ n: string }>(
				"select count(*)::text as n from ledger_entries",
			);
			return {
				refunds: Number(refunds.rows[0]?.n),
				ledgerEntries: Number(entries.rows[0]?.n),
			};
		};

		test.each([
			["no name and no credential", "", "", ""],
			["a name and no credential", "testapi", "", ""],
			["a credential and no name", "", "credential", ""],
			["a password and no name", "", "", "password"],
		])(
			"a refund of an M-PESA payment with %s answers PAYMENT_CAPABILITY_UNSUPPORTED and writes nothing",
			async (_label, name, credential, password) => {
				setInitiator(name, credential, password);
				const { intent } = await seedSucceededIntent(1_000);
				const before = await rowCounts();

				const error = await expectApiError(() =>
					create({ payment_intent_id: intent.id, amount: 1_000 }),
				);

				expect(error.errorCode).toBe("PAYMENT_CAPABILITY_UNSUPPORTED");
				expect(Number(error.statusCode)).toBe(409);
				expect(await rowCounts()).toEqual(before);
				expect(enqueuedJobs).toEqual([]);
			},
		);

		test.each([
			["a name and a credential", "testapi", "credential", ""],
			["a name and a password", "testapi", "", "password"],
		])(
			"a refund with %s is created",
			async (_label, name, credential, password) => {
				setInitiator(name, credential, password);
				const { intent } = await seedSucceededIntent(1_000);

				const { status, body } = await create({
					payment_intent_id: intent.id,
					amount: 1_000,
				});

				expect(status).toBe(201);
				expect(body.amount).toBe(1_000);
				expect((await rowCounts()).refunds).toBe(1);
			},
		);
	},
);
