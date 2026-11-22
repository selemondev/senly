import { randomUUID } from "node:crypto";

import { ApiError, createRefundError, EndpointError } from "@senly/errors";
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
	setDefaultTimeout,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { createRefund, processRefund } from "@/core/api/routes/refunds/index";
import { stripPrefix } from "@/core/db/utils";
import {
	handleRefundInitiation,
	handleRefundResult,
} from "@/core/queue/workers/worker";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const paymentRegistry = createTestPaymentRegistry();

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

type RefundBody = { id: string; amount: number; status: string };

const expectApiError = async (operation: () => Promise<unknown>) => {
	try {
		await operation();
	} catch (error) {
		const cause = error instanceof EndpointError ? error.cause : error;
		expect(cause).toBeInstanceOf(ApiError);
		return cause as ApiError;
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
			context = {
				options: {
					version: "2026-08-27",
					redis: { get: async () => null, set: async () => "OK" },
				},
				version: "2026-08-27",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: {
					payment: {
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
					debug: () => {},
					info: () => {},
					warn: () => {},
					error: () => {},
				},
				paymentRegistry,
			} as unknown as PaymentContext;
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
			body: Record<string, unknown>,
			key = randomUUID(),
		): Promise<{ status: number; body: RefundBody }> => {
			const response = (await (createRefund(rateLimiters) as DirectEndpoint)({
				body,
				context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
					headers: { "idempotency-key": key },
				}),
				asResponse: true,
			})) as Response;
			return {
				status: response.status,
				body: (await response.json()) as RefundBody,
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
					provider: PaymentProviders.DARAJA,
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
			"a refund of an M-PESA payment with %s answers REFUND_INITIATOR_NOT_CONFIGURED and writes nothing",
			async (_label, name, credential, password) => {
				setInitiator(name, credential, password);
				const { intent } = await seedSucceededIntent(1_000);
				const before = await rowCounts();

				const error = await expectApiError(() =>
					create({ payment_intent_id: intent.id, amount: 1_000 }),
				);

				expect(error.errorCode).toBe("REFUND_INITIATOR_NOT_CONFIGURED");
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
