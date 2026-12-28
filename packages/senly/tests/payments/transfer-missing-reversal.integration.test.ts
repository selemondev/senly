import { setDefaultTimeout } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import { createEvmTwin, findEvmNetworkById } from "@senly/provider/stablecoins";
import {
	CollectionMethod,
	Currency,
	PaymentIntentStatus,
	RefundReason,
	Transaction,
	TransactionStatus,
} from "@senly/shared";
import type { Job } from "bullmq";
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
import { createExternalReversal } from "@/core/api/routes/payment-intents";
import { createRefund, retrieveRefund } from "@/core/api/routes/refunds";
import { lateCheckoutCreditKey } from "@/core/checkout/late-payment-credit";
import { creditBalance } from "@/core/customer-balance";
import { stripPrefix } from "@/core/db/utils";
import { paymentCapturedPosting, postLedgerGroup } from "@/core/ledger";
import type { PaymentProviderAdapter } from "@/core/payments/contract";
import { ledgerNetwork } from "@/core/payments/ledger-network";
import { ProviderRegistry } from "@/core/payments/provider-registry";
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

const skip = integrationUnavailableReason();
const VERSION = "2026-11-26";
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
});
const PAYER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const DESTINATION = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const NOTE = "Base recheck found the transfer missing after a reorg";

const answerSchema = z.looseObject({
	id: z.string(),
	status: z.string().optional(),
	reasons: z.array(z.string()).optional(),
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

const withoutRecordedRefunds = (
	adapter: PaymentProviderAdapter,
): PaymentProviderAdapter => ({
	...adapter,
	describe: () => ({ ...adapter.describe(), refunds: "provider" }),
});

describe.skipIf(skip !== null)(
	"external reversal of a chain transfer found missing (real PostgreSQL)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let context: PaymentContext;

		const contextWith = (registry: ProviderRegistry): PaymentContext =>
			partialFake<PaymentContext>({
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
				paymentRegistry: registry,
				internalQueues: partialFake<InternalQueues>({
					payment: partialFake<InternalQueues["payment"]>({
						add: async () => partialFake<Job>({}),
					}),
				}),
			});

		beforeAll(async () => {
			kit = await createTestDatabase();
			context = contextWith(new ProviderRegistry().register(createEvmTwin()));
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		const seedPaidUsdcIntent = async (
			amount: number,
			flow: "PAYER_TRANSFER" | "UNSOLICITED" = "PAYER_TRANSFER",
		) => {
			const usdc = findEvmNetworkById("base")?.assets[0];
			if (usdc === undefined) throw new Error("the registry has no Base USDC");
			const customer = await kit.internalAdapter.createCustomer({
				email: `reversal-${randomUUID()}@example.com`,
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
				account: PAYER,
				flow,
				amount,
				currency: Currency.USD,
				asset_id: usdc.id,
				asset_symbol: usdc.symbol,
				asset_decimals: usdc.decimals,
				asset_unit: usdc.unit,
				asset_amount: BigInt(amount) * 10_000n,
			});
			await kit.pool.query(
				"update payment_attempts set status = 'SUCCEEDED', payer_type = 'address', payer_identifier = $2 where id = $1",
				[stripPrefix(attempt.id), DESTINATION.toLowerCase()],
			);
			const receipt = await kit.internalAdapter.createPaymentReceipt({
				provider: "EVM",
				network: "base",
				asset_id: usdc.id,
				asset_amount: (BigInt(amount) * 10_000n).toString(),
				provider_transaction_id: `0x${randomBytes(32).toString("hex")}`,
				payment_reference: intent.id,
				amount,
				currency: Currency.USD,
				provider_transaction_time: "20261128000000",
				occurred_at: Math.floor(Date.now() / 1000),
				account: PAYER,
				payer_phone_number: "",
				payer_type: "address",
				payer_identifier: DESTINATION.toLowerCase(),
				payer_is_masked: false,
				payment_intent_id: intent.id,
				status: "SETTLED",
				raw: {},
			});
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
			return { intent, receipt };
		};

		const request = () =>
			new Request("https://merchant.example.com", { method: "POST" });

		const reverse = (
			intentId: string,
			body: Record<string, string | number>,
			idempotencyKey: string | null = randomUUID(),
			on: PaymentContext = context,
		) =>
			settle(
				// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
				createExternalReversal(rateLimiters) as DirectEndpoint,
				{
					body,
					params: { id: intentId },
					headers:
						idempotencyKey === null
							? {}
							: { "idempotency-key": idempotencyKey },
					context: on,
					request: request(),
					asResponse: true,
				},
			);

		const approve = (approvalId: string, actor: string) =>
			settle(
				// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
				approveOperatorApproval(rateLimiters) as DirectEndpoint,
				{
					body: { actor },
					params: { id: `oap_${stripPrefix(approvalId)}` },
					context,
					request: request(),
					asResponse: true,
				},
			);

		const ledgerRows = async () => {
			const { rows } = await kit.pool.query<{
				account: string;
				direction: string;
				amount: number;
				currency: string;
			}>("select account, direction, amount, currency from ledger_entries");
			return rows;
		};

		const refundRows = async () => {
			const { rows } = await kit.pool.query<{
				reason: string;
				status: string;
				provider_reference: string;
			}>("select reason, status, provider_reference from refunds");
			return rows;
		};

		const flagMissing = (receiptId: string) =>
			kit.internalAdapter.flagSettledPaymentReceiptNeedsReview(
				receiptId,
				"settled_transfer_missing",
			);

		test("refuses a reversal on a chain intent with no missing receipt", async () => {
			const { intent } = await seedPaidUsdcIntent(775);

			const refused = await reverse(intent.id, {
				actor: "ops-wanjiku",
				note: NOTE,
			});

			expect(refused).toMatchObject({
				status: 409,
				code: "EXTERNAL_REVERSAL_TRANSFER_NOT_MISSING",
			});
			expect(await refundRows()).toEqual([]);
			expect(await ledgerRows()).toEqual([]);
		});

		test("requires note and an Idempotency-Key on a chain intent", async () => {
			const { intent, receipt } = await seedPaidUsdcIntent(775);
			await flagMissing(receipt.id);

			expect(await reverse(intent.id, { actor: "ops-wanjiku" })).toMatchObject({
				status: 400,
				code: "VALIDATION_ERROR",
			});
			expect(
				await reverse(intent.id, { actor: "ops-wanjiku", note: NOTE }, null),
			).toMatchObject({ status: 400, code: "IDEMPOTENCY_KEY_REQUIRED" });
			expect(
				await reverse(intent.id, {
					actor: "ops-wanjiku",
					note: NOTE,
					amount: 300,
				}),
			).toMatchObject({ status: 400, code: "VALIDATION_ERROR" });
			expect(await refundRows()).toEqual([]);
		});

		test.each([
			[
				"PAYER_TRANSFER",
				"an unregistered chain adapter",
				() => new ProviderRegistry(),
			],
			[
				"UNSOLICITED",
				"an unregistered chain adapter",
				() => new ProviderRegistry(),
			],
			[
				"PAYER_TRANSFER",
				"a chain adapter that does not record refunds",
				() =>
					new ProviderRegistry().register(
						withoutRecordedRefunds(createEvmTwin()),
					),
			],
		] as const)(
			"refuses a reversal of a %s payment with PAYMENT_CAPABILITY_UNSUPPORTED for %s",
			async (flow, _label, registry) => {
				const { intent, receipt } = await seedPaidUsdcIntent(775, flow);
				await flagMissing(receipt.id);

				const refused = await reverse(
					intent.id,
					{ actor: "ops-wanjiku", note: NOTE, provider_reference: "RVS_1" },
					randomUUID(),
					contextWith(registry()),
				);

				expect(refused).toMatchObject({
					status: 409,
					code: "PAYMENT_CAPABILITY_UNSUPPORTED",
				});
				expect(await refundRows()).toEqual([]);
				expect(await ledgerRows()).toEqual([]);
			},
		);

		test("answers 202 for a missing receipt, posts nothing until a second actor approves, then credits PROVIDER_CLEARING once and audits the actor and note", async () => {
			const { intent, receipt } = await seedPaidUsdcIntent(775);
			await flagMissing(receipt.id);
			const key = randomUUID();

			const held = await reverse(
				intent.id,
				{ actor: "ops-wanjiku", note: NOTE },
				key,
			);
			expect(held).toMatchObject({
				status: 202,
				body: { status: "pending", reasons: ["transfer_missing"] },
			});
			const replayed = await reverse(
				intent.id,
				{ actor: "ops-wanjiku", note: NOTE },
				key,
			);
			expect(replayed).toMatchObject({
				status: 202,
				body: { id: held.body?.id },
			});
			expect(await refundRows()).toEqual([]);
			expect(await ledgerRows()).toEqual([]);

			const approvalId = held.body?.id ?? "";
			const self = await approve(approvalId, "ops-wanjiku");
			expect(self.status).toBe(409);
			expect(await refundRows()).toEqual([]);

			const approved = await approve(approvalId, "ops-otieno");
			expect(approved.status).toBe(200);
			const refundId = z
				.object({ result: z.object({ id: z.string() }) })
				.parse(approved.body).result.id;
			const published = await settle(
				// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
				retrieveRefund(rateLimiters) as DirectEndpoint,
				{
					params: { id: refundId },
					context,
					request: new Request("https://merchant.example.com"),
					asResponse: true,
				},
			);
			expect(published).toMatchObject({
				status: 200,
				body: { reason: "TRANSFER_MISSING" },
			});
			const { rows: succeeded } = await kit.pool.query<{
				data: { refund: { reason: string } };
			}>("select data from events where type = 'refund.succeeded'");
			expect(succeeded.map((row) => row.data.refund.reason)).toEqual([
				"TRANSFER_MISSING",
			]);

			expect(await refundRows()).toEqual([
				{
					reason: RefundReason.TRANSFER_MISSING,
					status: "SUCCEEDED",
					provider_reference: receipt.id,
				},
			]);
			const clearingCredits = (await ledgerRows()).filter(
				(row) =>
					row.account === "PROVIDER_CLEARING" && row.direction === "CREDIT",
			);
			expect(clearingCredits).toEqual([
				{
					account: "PROVIDER_CLEARING",
					direction: "CREDIT",
					amount: 775,
					currency: Currency.USD,
				},
			]);

			const { rows: audits } = await kit.pool.query<{
				actor_id: string;
				metadata: { requested_by: string; note: string };
			}>(
				"select actor_id, metadata from audit_logs where object_type = 'refund'",
			);
			expect(audits).toEqual([
				{
					actor_id: "ops-otieno",
					metadata: expect.objectContaining({
						requested_by: "ops-wanjiku",
						note: NOTE,
					}),
				},
			]);

			const repeat = await reverse(intent.id, {
				actor: "ops-wanjiku",
				note: NOTE,
			});
			expect(repeat).toMatchObject({
				status: 409,
				code: "REFUND_PROVIDER_REFERENCE_IN_USE",
			});
			await expect(
				kit.internalAdapter.createRefund({
					payment_intent_id: intent.id,
					customer_id: intent.customer_id,
					amount: 775,
					currency: Currency.USD,
					provider: "EVM",
					external_reversal: {
						provider_reference: receipt.id,
						reversed_at: new Date(),
						reason: RefundReason.TRANSFER_MISSING,
					},
				}),
			).rejects.toThrow();
			expect(await refundRows()).toHaveLength(1);
			expect(
				(await ledgerRows()).filter(
					(row) =>
						row.account === "PROVIDER_CLEARING" && row.direction === "CREDIT",
				),
			).toHaveLength(1);
		});

		test("refuses a refund of a chain-paid intent with PAYMENT_CAPABILITY_UNSUPPORTED when the adapter does not record refunds", async () => {
			const { intent } = await seedPaidUsdcIntent(775);

			const refused = await settle(
				// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
				createRefund(rateLimiters) as DirectEndpoint,
				{
					body: {
						payment_intent_id: intent.id,
						amount: 775,
						reason: RefundReason.REQUESTED_BY_CUSTOMER,
						actor: "ops-wanjiku",
						destination: DESTINATION,
					},
					headers: { "idempotency-key": randomUUID() },
					context: contextWith(
						new ProviderRegistry().register(
							withoutRecordedRefunds(createEvmTwin()),
						),
					),
					request: request(),
					asResponse: true,
				},
			);

			expect(refused).toMatchObject({
				status: 409,
				code: "PAYMENT_CAPABILITY_UNSUPPORTED",
			});
			expect(await refundRows()).toEqual([]);
		});

		const AMOUNT = 1_160;
		const VAT = 160;

		const missingAfterLateCredit = async (spent: number) => {
			const { intent, receipt } = await seedPaidUsdcIntent(AMOUNT);
			await postLedgerGroup(
				kit.adapter,
				paymentCapturedPosting({
					amount: AMOUNT,
					currency: Currency.USD,
					network: ledgerNetwork("EVM"),
					tax: VAT,
					sourceId: stripPrefix(intent.id),
				}),
			);
			const writer = { apiVersion: VERSION, requestId: "late-credit" };
			await creditBalance(
				kit.internalAdapter,
				kit.adapter,
				{
					customerId: intent.customer_id,
					type: "ADJUSTMENT",
					amount: AMOUNT,
					currency: Currency.USD,
					tax: VAT,
					paymentIntentId: intent.id,
					idempotencyKey: lateCheckoutCreditKey("expired_checkout", intent.id),
				},
				writer,
			);
			if (spent > 0) {
				const draft = await kit.internalAdapter.createInvoice({
					customer_id: intent.customer_id,
					currency: Currency.USD,
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
				});
				await kit.internalAdapter.createInvoiceItem({
					invoice_id: draft.id,
					description: "Workshop seat",
					unit_amount: spent,
					quantity: 1,
					currency: Currency.USD,
				});
				const finalized = await kit.internalAdapter.finalizeInvoice(
					stripPrefix(draft.id),
				);
				expect(finalized).toMatchObject({
					status: "PAID",
					balance_applied: spent,
					amount_due: 0,
				});
			}
			await flagMissing(receipt.id);
			const held = await reverse(intent.id, {
				actor: "ops-wanjiku",
				note: NOTE,
			});
			expect(held.status).toBe(202);
			const approved = await approve(held.body?.id ?? "", "ops-otieno");
			expect(approved.status).toBe(200);

			const { rows: balance } = await kit.pool.query<{ balance: string }>(
				"select balance::text as balance from customer_balances where customer_id = $1 and currency = 'USD'",
				[stripPrefix(intent.customer_id)],
			);
			const { rows: reversal } = await kit.pool.query<{
				status: string;
				review_reason: string | null;
			}>(
				"select status, review_reason from refunds where reason = 'TRANSFER_MISSING'",
			);
			const { rows: reviews } = await kit.pool.query<{
				review: {
					reason: string;
					refund_amount: number;
					refundable_amount: number;
				};
			}>(
				"select data->'review' as review from events where type = 'refund.review_required'",
			);
			const net = new Map<string, number>();
			for (const row of await ledgerRows()) {
				net.set(
					row.account,
					(net.get(row.account) ?? 0) +
						(row.direction === "CREDIT" ? 1 : -1) * Number(row.amount),
				);
			}
			return {
				balance: Number(balance[0]?.balance ?? 0),
				reversal,
				reviews: reviews.map((row) => row.review),
				ledger: {
					VAT_PAYABLE: net.get("VAT_PAYABLE") ?? 0,
					REVENUE: net.get("REVENUE") ?? 0,
					others: [...net].filter(
						([account, amount]) =>
							account !== "VAT_PAYABLE" &&
							account !== "REVENUE" &&
							amount !== 0,
					),
				},
			};
		};

		test("takes the whole USD 11.60 late-payment credit and its USD 1.60 VAT back when an approved reversal finds the transfer missing", async () => {
			expect(await missingAfterLateCredit(0)).toEqual({
				balance: 0,
				reversal: [{ status: "SUCCEEDED", review_reason: null }],
				reviews: [],
				ledger: { VAT_PAYABLE: 0, REVENUE: 0, others: [] },
			});
		});

		test("takes back the USD 5.80 left after USD 5.80 of the credit paid an invoice, with no negative balance, VAT reversed exactly and the spent part flagged for review", async () => {
			expect(await missingAfterLateCredit(580)).toEqual({
				balance: 0,
				reversal: [
					{ status: "SUCCEEDED", review_reason: "late_credit_already_spent" },
				],
				reviews: [
					{
						reason: "late_credit_already_spent",
						refund_amount: AMOUNT,
						refundable_amount: 580,
					},
				],
				ledger: { VAT_PAYABLE: 0, REVENUE: 0, others: [] },
			});
		});
	},
);
