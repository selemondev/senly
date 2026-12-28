import { setDefaultTimeout } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import { evm } from "@senly/provider/evm";
import { createEvmTwin, findEvmNetworkById } from "@senly/provider/stablecoins";
import {
	Currency,
	PaymentIntentStatus,
	RefundReason,
	Transaction,
	TransactionStatus,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";
import * as z from "zod";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { approveOperatorApproval } from "@/core/api/routes/operator-approvals";
import { createRefund, processRefund } from "@/core/api/routes/refunds";
import { simulateTestClockTransfer } from "@/core/api/routes/test-clocks";
import { stripPrefix } from "@/core/db/utils";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { captureProviders } from "@/core/providers/configured";
import { loadBullmq } from "@/core/queue/bullmq";
import { createQueues } from "@/core/queue/queues/queue.config";
import { handleRefundCheck } from "@/core/queue/workers/neutral-refunds";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import type {
	DirectEndpoint,
	DirectEndpointInput,
} from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import { installCatalog } from "@/test-support/provider-scope";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const skip = integrationUnavailableReason() ?? redisUnavailableReason();
const VERSION = "2026-11-26";
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
});
const PAYER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const DESTINATION = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const OTHER_DESTINATION = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";
const FROZEN = new Date("2031-03-01T09:00:00.000Z");

const answerSchema = z.looseObject({
	id: z.string().optional(),
	status: z.string().optional(),
	trans_id: z.string().optional(),
});

type Outcome = {
	status: number;
	code: string | null;
	body: z.infer<typeof answerSchema> | null;
};

const settle = async (
	endpoint: DirectEndpoint,
	input: DirectEndpointInput,
): Promise<Outcome> => {
	try {
		const response = await endpoint(input);
		if (!(response instanceof Response)) {
			throw new Error("the endpoint did not answer with a Response");
		}
		return {
			status: response.status,
			code: null,
			body: answerSchema.parse(await response.json()),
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
		throw error;
	}
};

describe.skipIf(skip !== null)(
	"recorded refunds driven by scripted twin transfers (real PostgreSQL)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let restoreCatalog: (() => void) | undefined;
		let redis: TestRedis;
		let queues: InternalQueues;
		let context: PaymentContext;
		let clockId: string;
		const base = findEvmNetworkById("base");

		beforeAll(async () => {
			if (base === undefined) throw new Error("the registry has no Base");
			restoreCatalog = installCatalog(
				captureProviders({ providers: { evm: evm() }, mode: "test" }),
			);
			await loadBullmq();
			kit = await createTestDatabase();
			redis = await createTestRedis();
			queues = createQueues({
				connection: redis.connection,
				prefix: `twin-refunds-${randomUUID()}`,
			});
			context = partialFake<PaymentContext>({
				options: partialFake<PaymentContext["options"]>({
					version: VERSION,
					testClocks: true,
				}),
				version: VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: queues,
				runtimeEvents: partialFake<PaymentContext["runtimeEvents"]>({
					emit: <T>(value: T) => value,
				}),
				plugins: [],
				pluginEvents: {},
				logger: partialFake<PaymentContext["logger"]>({
					info: () => {},
					warn: () => {},
					error: () => {},
				}),
				paymentRegistry: new ProviderRegistry().registerTwin(
					createEvmTwin({ networks: [base] }),
				),
			});
		}, 120_000);

		afterAll(async () => {
			restoreCatalog?.();
			await Promise.all(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await redis?.teardown();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			const clock = await kit.internalAdapter.createTestClock({
				name: `twin-refunds-${randomUUID()}`,
				frozen_time: FROZEN,
			});
			clockId = clock.id;
		});

		const request = () =>
			new Request("https://merchant.example.com", { method: "POST" });

		const seedPaidUsdcIntent = async () => {
			const usdc = base?.assets.find((asset) => asset.symbol === "USDC");
			if (usdc === undefined) throw new Error("the registry has no Base USDC");
			const customer = await kit.internalAdapter.createCustomer({
				email: `twin-refund-${randomUUID()}@example.com`,
				first_name: "Wanjiku",
				test_clock_id: clockId,
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 775,
				currency: Currency.USD,
				customer_id: customer.id,
				provider: "EVM",
			});
			const attempt = await kit.internalAdapter.createPaymentAttempt({
				payment_intent_id: intent.id,
				provider: "EVM",
				network: "base",
				account: PAYER,
				flow: "PAYER_TRANSFER",
				amount: 775,
				currency: Currency.USD,
				asset_id: usdc.id,
				asset_symbol: usdc.symbol,
				asset_decimals: usdc.decimals,
				asset_unit: usdc.unit,
				asset_amount: 7_750_000n,
			});
			await kit.pool.query(
				"update payment_attempts set status = 'SUCCEEDED', payer_type = 'address', payer_identifier = $2 where id = $1",
				[stripPrefix(attempt.id), DESTINATION.toLowerCase()],
			);
			const paidHash = `0x${randomBytes(32).toString("hex")}`;
			await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{
					status: PaymentIntentStatus.SUCCEEDED,
					provider_transaction_id: paidHash,
					completed_at: FROZEN,
				},
			);
			await kit.internalAdapter.createTransaction({
				currency: Currency.USD,
				customer_id: customer.id,
				payment_intent_id: intent.id,
				amount: 775,
				type: Transaction.PAYMENT,
				status: TransactionStatus.COMPLETED,
				provider: "EVM",
				provider_reference: paidHash,
			});
			return intent;
		};

		const createdRefund = async (destinationOverride = false) => {
			const intent = await seedPaidUsdcIntent();
			const created = await settle(
				// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
				createRefund(rateLimiters) as DirectEndpoint,
				{
					body: {
						payment_intent_id: intent.id,
						amount: 775,
						reason: RefundReason.REQUESTED_BY_CUSTOMER,
						actor: "ops-wanjiku",
						destination: DESTINATION,
						destination_override: destinationOverride,
					},
					headers: { "idempotency-key": randomUUID() },
					context,
					request: request(),
					asResponse: true,
				},
			);
			return { created, refundId: created.body?.id ?? "" };
		};

		const scriptOutbound = (body: Record<string, string | number>) =>
			settle(
				// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
				simulateTestClockTransfer(rateLimiters) as DirectEndpoint,
				{
					params: { id: clockId },
					body: {
						direction: "outbound",
						network: "base",
						destination: DESTINATION,
						amount: 775,
						...body,
					},
					context,
					request: request(),
					asResponse: true,
				},
			);

		const scriptedTransaction = async (
			body: Record<string, string | number> = {},
		) => {
			const scripted = await scriptOutbound(body);
			expect(scripted.status).toBe(200);
			return scripted.body?.trans_id ?? "";
		};

		const attach = (refundId: string, reference: string) =>
			settle(
				// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
				processRefund(rateLimiters) as DirectEndpoint,
				{
					body: { external_transfer: { network: "base", reference } },
					params: { id: refundId },
					context,
					request: request(),
					asResponse: true,
				},
			);

		const runCheck = (refundId: string) =>
			handleRefundCheck(
				{ refund_id: refundId, network: "base" },
				{
					context,
					adapter: kit.adapter,
					internalAdapter: kit.internalAdapter,
					apiVersion: VERSION,
					queues,
				},
			);

		test("a recorded refund goes from created to verified on a twin", async () => {
			const { created, refundId } = await createdRefund();
			expect(created.body).toMatchObject({
				status: "PENDING",
				transfer_status: "awaiting_transfer",
			});
			const reference = await scriptedTransaction();

			const processed = await attach(refundId, reference);

			expect(processed.body).toMatchObject({
				status: "SUCCEEDED",
				transfer_status: "verified",
				provider_receipt: reference,
			});
		});

		test("a refund awaiting approval settles on a twin after approval", async () => {
			const { created, refundId } = await createdRefund(true);
			expect(created.status).toBe(202);
			expect(created.body).toMatchObject({
				transfer_status: "awaiting_approval",
			});
			const { rows } = await kit.pool.query<{ id: string }>(
				"select id from operator_approvals where object_id = $1 and status = 'pending'",
				[refundId],
			);
			const approved = await settle(
				// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
				approveOperatorApproval(rateLimiters) as DirectEndpoint,
				{
					body: { actor: "ops-otieno" },
					params: { id: `oap_${rows[0]?.id ?? ""}` },
					context,
					request: request(),
					asResponse: true,
				},
			);
			expect(approved.status).toBe(200);

			const processed = await attach(refundId, await scriptedTransaction());

			expect(processed.body).toMatchObject({ status: "SUCCEEDED" });
		});

		test.each([
			["amount", { amount: 774 }],
			["destination", { destination: OTHER_DESTINATION }],
		])(
			"a scripted transfer with the wrong %s fails with REFUND_TRANSFER_INVALID",
			async (field, body) => {
				const { refundId } = await createdRefund();

				const processed = await attach(
					refundId,
					await scriptedTransaction(body),
				);

				expect(processed.body).toMatchObject({
					status: "FAILED",
					transfer_status: "rejected",
					last_error: {
						code: "refund_transfer_invalid",
						details: { field },
					},
				});
			},
		);

		test("a reverted scripted transfer fails the refund", async () => {
			const { refundId } = await createdRefund();

			const processed = await attach(
				refundId,
				await scriptedTransaction({ status: "reverted" }),
			);

			expect(processed.body).toMatchObject({
				status: "FAILED",
				last_error: { code: "refund_transfer_reverted" },
			});
		});

		test("a pending scripted transfer settles the refund once scripted as final", async () => {
			const { refundId } = await createdRefund();
			const reference = await scriptedTransaction({ status: "pending" });

			const processed = await attach(refundId, reference);
			expect(processed.body).toMatchObject({
				status: "PROCESSING",
				transfer_status: "checking",
			});

			await scriptedTransaction({ transaction: reference });
			expect(await runCheck(refundId)).toMatchObject({ status: "settled" });
			const { rows } = await kit.pool.query(
				"select status, transfer_status from refunds where id = $1",
				[stripPrefix(refundId)],
			);
			expect(rows[0]).toMatchObject({
				status: "SUCCEEDED",
				transfer_status: "verified",
			});
		});

		test("a transaction the twin never saw leaves the refund checking as not found", async () => {
			const { refundId } = await createdRefund();
			await scriptedTransaction();

			const processed = await attach(
				refundId,
				`0x${randomBytes(32).toString("hex")}`,
			);

			expect(processed.body).toMatchObject({
				status: "PROCESSING",
				transfer_status: "checking",
			});
			expect(await runCheck(refundId)).toMatchObject({ status: "not_found" });
		});

		test("refuses an outbound transfer without a destination or with an invalid one", async () => {
			await expect(
				// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
				(simulateTestClockTransfer(rateLimiters) as DirectEndpoint)({
					params: { id: clockId },
					body: { direction: "outbound", network: "base", amount: 775 },
					context,
					request: request(),
					asResponse: true,
				}),
			).rejects.toMatchObject({
				statusCode: 400,
				body: {
					code: "VALIDATION_ERROR",
					message: "destination is required.",
				},
			});

			expect(
				await scriptOutbound({ destination: "not-an-address" }),
			).toMatchObject({ status: 400, code: "PAYMENT_PAYER_INVALID" });
		});
	},
);
