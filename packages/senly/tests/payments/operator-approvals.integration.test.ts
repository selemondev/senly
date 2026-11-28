import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import {
	Currency,
	PaymentIntentStatus,
	Transaction,
	TransactionStatus,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "vitest";
import * as z from "zod";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { approveOperatorApproval } from "@/core/api/routes/operator-approvals";
import { createExternalReversal } from "@/core/api/routes/payment-intents";
import { stripPrefix } from "@/core/db/utils";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import {
	createEvmTwin,
	findEvmNetworkById,
} from "@/core/providers/stablecoins";
import type { PaymentContext } from "@/core/types/context";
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

const skip = integrationUnavailableReason();
const VERSION = "2026-11-26";
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
});

const answerSchema = z.looseObject({ id: z.string() });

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
	"operator approvals for external reversals (real PostgreSQL)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			context = partialFake<PaymentContext>({
				options: partialFake<PaymentContext["options"]>({ version: VERSION }),
				version: VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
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
				paymentRegistry: new ProviderRegistry().register(createEvmTwin()),
			});
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		const seedPaidUsdcIntent = async (amount: number) => {
			const usdc = findEvmNetworkById("base")?.assets[0];
			if (usdc === undefined) throw new Error("the registry has no Base USDC");
			const customer = await kit.internalAdapter.createCustomer({
				email: `approval-${randomUUID()}@example.com`,
				first_name: "Wanjiku",
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount,
				currency: Currency.USD,
				customer_id: customer.id,
				provider: "EVM",
			});
			const attempt = await kit.internalAdapter.createPaymentAttempt({
				payment_intent_id: intent.id,
				provider: "EVM",
				network: "base",
				account: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
				flow: "PAYER_TRANSFER",
				amount,
				currency: Currency.USD,
				asset_id: usdc.id,
				asset_symbol: usdc.symbol,
				asset_decimals: usdc.decimals,
				asset_unit: usdc.unit,
				asset_amount: BigInt(amount) * 10_000n,
			});
			await kit.pool.query(
				"update payment_attempts set status = 'SUCCEEDED' where id = $1",
				[stripPrefix(attempt.id)],
			);
			const txHash = `0x${randomUUID().replaceAll("-", "")}`;
			await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{
					status: PaymentIntentStatus.SUCCEEDED,
					provider_transaction_id: txHash,
					completed_at: new Date(),
				},
			);
			const receipt = await kit.internalAdapter.createPaymentReceipt({
				provider: "EVM",
				network: "base",
				asset_id: usdc.id,
				asset_amount: (BigInt(amount) * 10_000n).toString(),
				provider_transaction_id: txHash,
				payment_reference: intent.id,
				amount,
				currency: Currency.USD,
				provider_transaction_time: "20261128000000",
				provider_recorded_at: Math.floor(Date.now() / 1000),
				receiver_account_id: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
				payer_phone_number: "",
				payer_is_masked: false,
				payment_intent_id: intent.id,
				status: "SETTLED",
				raw_payload: {},
			});
			await kit.internalAdapter.flagSettledPaymentReceiptNeedsReview(
				receipt.id,
				"settled_transfer_missing",
			);
			await kit.internalAdapter.createTransaction({
				currency: Currency.USD,
				customer_id: customer.id,
				payment_intent_id: intent.id,
				amount,
				type: Transaction.PAYMENT,
				status: TransactionStatus.COMPLETED,
				provider: "EVM",
				provider_reference: txHash,
			});
			return intent;
		};

		const reverse = (intentId: string, actor: string) =>
			settle(
				// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
				createExternalReversal(rateLimiters) as DirectEndpoint,
				{
					body: { actor, note: "Recheck found the transfer missing" },
					params: { id: intentId },
					headers: { "idempotency-key": randomUUID() },
					context,
					request: new Request("https://merchant.example.com", {
						method: "POST",
					}),
					asResponse: true,
				},
			);

		const approve = (approvalId: string, actor: string) =>
			settle(
				// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
				approveOperatorApproval(rateLimiters) as DirectEndpoint,
				{
					body: { actor },
					params: { id: approvalId },
					context,
					request: new Request("https://merchant.example.com", {
						method: "POST",
					}),
					asResponse: true,
				},
			);

		const refundCount = async (intentId: string) => {
			const { rows } = await kit.pool.query<{ total: string }>(
				"select count(*) as total from refunds where payment_intent_id = $1",
				[stripPrefix(intentId)],
			);
			return Number(rows[0]?.total ?? 0);
		};

		const approvalIdOf = (outcome: Outcome): string => {
			const id = outcome.body?.id;
			if (outcome.status !== 202 || id === undefined || id === null) {
				throw new Error(
					`expected a 202 operator approval, got ${outcome.status}`,
				);
			}
			return String(id);
		};

		test("answers a 1,000 USDC reversal with 202 and records nothing until another operator approves it", async () => {
			const intent = await seedPaidUsdcIntent(100_000);

			const held = await reverse(intent.id, "ops-wanjiku");

			expect(held.status).toBe(202);
			expect(held.body).toMatchObject({
				object: "operator_approval",
				action: "payment_intent.external_reversal",
				status: "pending",
				reasons: ["transfer_missing", "high_value"],
				requested_by: "ops-wanjiku",
				amount: 100_000,
				currency: "USD",
				approval_kind: null,
			});
			expect(await refundCount(intent.id)).toBe(0);

			const approved = await approve(approvalIdOf(held), "ops-otieno");

			expect(approved.status).toBe(200);
			expect(approved.body).toMatchObject({
				status: "approved",
				approval_kind: "second_actor",
				decided_by: "ops-otieno",
				result: { object: "refund" },
			});
			expect(await refundCount(intent.id)).toBe(1);
		});

		test("refuses approval by the requesting actor before 24 hours and stores timed_self after", async () => {
			const intent = await seedPaidUsdcIntent(250_000);
			const held = await reverse(intent.id, "ops-wanjiku");
			const approvalId = approvalIdOf(held);

			const early = await approve(approvalId, "ops-wanjiku");

			expect(early).toMatchObject({
				status: 409,
				code: "OPERATOR_APPROVAL_SELF_TOO_EARLY",
			});
			expect(await refundCount(intent.id)).toBe(0);

			await kit.pool.query(
				"update operator_approvals set requested_at = requested_at - interval '25 hours', self_approve_after = self_approve_after - interval '25 hours' where id = $1",
				[stripPrefix(approvalId)],
			);
			const later = await approve(approvalId, "ops-wanjiku");

			expect(later.status).toBe(200);
			expect(later.body).toMatchObject({
				status: "approved",
				approval_kind: "timed_self",
				decided_by: "ops-wanjiku",
			});
			expect(await refundCount(intent.id)).toBe(1);

			const again = await approve(approvalId, "ops-otieno");
			expect(again).toMatchObject({
				status: 409,
				code: "OPERATOR_APPROVAL_NOT_PENDING",
			});
		});

		test("holds a 999.99 USDC reversal for approval with transfer_missing as its only reason", async () => {
			const intent = await seedPaidUsdcIntent(99_999);

			const held = await reverse(intent.id, "ops-wanjiku");

			expect(held).toMatchObject({
				status: 202,
				body: { reasons: ["transfer_missing"], requested_by: "ops-wanjiku" },
			});
			expect(await refundCount(intent.id)).toBe(0);
		});

		test.each([["ab"], ["studio:dashboard"], ["x".repeat(65)]])(
			"refuses the reversal for actor %j and records nothing",
			async (actor) => {
				const intent = await seedPaidUsdcIntent(99_999);

				await expect(reverse(intent.id, actor)).rejects.toMatchObject({
					statusCode: 400,
				});
				expect(await refundCount(intent.id)).toBe(0);
			},
		);
	},
);
