import { setDefaultTimeout } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import { evm, toEip55Address } from "@senly/provider/evm";
import { createEvmTwin, findEvmNetworkById } from "@senly/provider/stablecoins";
import {
	BenefitGrantStatus,
	BenefitType,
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
import {
	cancelRefund,
	createRefund,
	processRefund,
} from "@/core/api/routes/refunds";
import { grantBenefitsForPurchase } from "@/core/benefits/grant-service";
import {
	BALANCE_FUNDING_INTENT_KIND,
	creditBalance,
	debitBalance,
	INVOICE_VOID_PAID_RETURNED_KEY,
	readCustomerBalance,
} from "@/core/customer-balance";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { REFUND_CANCELED_DECIDER } from "@/core/payments/operator-controls";
import { paymentErrorForOwner } from "@/core/payments/provider-errors";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { recordRefundTransferOutcome } from "@/core/payments/recorded-refund";
import { resolvePaymentReceipt } from "@/core/payments/resolve-payment-receipt";
import { captureProviders } from "@/core/providers/configured";
import type { RefundCreateRequest, RefundProcessRequest } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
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

const skip = integrationUnavailableReason();
const VERSION = "2026-11-26";
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
});
const PAYER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const DESTINATION = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const txHash = () => `0x${randomBytes(32).toString("hex")}`;
const PAYER_BODY = DESTINATION.slice(2).toLowerCase();
const OTHER_DESTINATION = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";
const evmAddress = (body: string) => toEip55Address(`0x${body}`);

const answerSchema = z.looseObject({ id: z.string() });
const refusalReasonSchema = z.string().nullable().catch(null);

type Outcome = {
	status: number;
	code: string | null;
	reason: string | null;
	message: string | null;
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
			reason: null,
			message: null,
			body: answerSchema.parse(await response.json()),
		};
	} catch (error) {
		const cause = error instanceof EndpointError ? error.cause : error;
		if (cause instanceof ApiError) {
			return {
				status: Number(cause.statusCode),
				code: cause.errorCode,
				reason: refusalReasonSchema.parse(cause.context?.reason ?? null),
				message: cause.message,
				body: null,
			};
		}
		throw error;
	}
};

describe.skipIf(skip !== null)(
	"recorded refunds of chain payments (real PostgreSQL)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let context: PaymentContext;
		let restoreCatalog: (() => void) | undefined;

		beforeAll(async () => {
			restoreCatalog = installCatalog(
				captureProviders({ providers: { evm: evm() }, mode: "test" }),
			);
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
				internalQueues: partialFake<InternalQueues>({
					payment: partialFake<InternalQueues["payment"]>({
						add: async () => partialFake<Job>({}),
					}),
				}),
			});
		}, 120_000);

		afterAll(async () => {
			restoreCatalog?.();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		const seedPaidUsdcIntent = async (
			amount: number,
			options: {
				balanceFunding?: boolean;
				invoiced?: boolean;
				receiptPayer?: string | null;
			} = {},
		) => {
			const usdc = findEvmNetworkById("base")?.assets[0];
			if (usdc === undefined) throw new Error("the registry has no Base USDC");
			const customer = await kit.internalAdapter.createCustomer({
				email: `refund-${randomUUID()}@example.com`,
				first_name: "Wanjiku",
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount,
				currency: Currency.USD,
				customer_id: customer.id,
				provider: "EVM",
				metadata:
					options.balanceFunding === true
						? { kind: BALANCE_FUNDING_INTENT_KIND }
						: undefined,
			});
			const attempt = await kit.internalAdapter.createPaymentAttempt({
				payment_intent_id: intent.id,
				provider: "EVM",
				network: "base",
				account: PAYER,
				flow: "PAYER_TRANSFER",
				amount,
				currency: Currency.USD,
				asset_id: usdc.id,
				asset_symbol: usdc.symbol,
				asset_decimals: usdc.decimals,
				asset_unit: usdc.unit,
				asset_amount: BigInt(amount) * 10_000n,
			});
			const payerOnReceipt = options.receiptPayer !== undefined;
			await kit.pool.query(
				"update payment_attempts set status = 'SUCCEEDED', payer_type = $3, payer_identifier = $2 where id = $1",
				[
					stripPrefix(attempt.id),
					payerOnReceipt ? null : DESTINATION.toLowerCase(),
					payerOnReceipt ? null : "address",
				],
			);
			const receiptPayer = options.receiptPayer ?? null;
			if (receiptPayer !== null) {
				await kit.internalAdapter.createPaymentReceipt({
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
					payer_identifier: receiptPayer,
					payer_is_masked: false,
					payment_intent_id: intent.id,
					status: "SETTLED",
					raw: {},
				});
			}
			if (options.invoiced === true) {
				const invoice = await kit.internalAdapter.createInvoice({
					currency: Currency.USD,
					customer_id: customer.id,
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
				});
				await kit.pool.query(
					"update payment_intents set invoice_id = $1 where id = $2",
					[stripPrefix(invoice.id), stripPrefix(intent.id)],
				);
			}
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
			return intent;
		};

		const request = () =>
			new Request("https://merchant.example.com", { method: "POST" });

		const refund = (
			body: Partial<RefundCreateRequest>,
			on: PaymentContext = context,
		) =>
			settle(
				// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
				createRefund(rateLimiters) as DirectEndpoint,
				{
					body,
					headers: { "idempotency-key": randomUUID() },
					context: on,
					request: request(),
					asResponse: true,
				},
			);

		const screenedBy = (
			screenTransfer: SenlyOptions["screenTransfer"],
		): PaymentContext => ({
			...context,
			options: { ...context.options, screenTransfer },
		});

		const ledgerEntryCount = async () => {
			const { rows } = await kit.pool.query<{ total: string }>(
				"select count(*) as total from ledger_entries",
			);
			return Number(rows[0]?.total ?? 0);
		};

		const attach = (
			refundId: string,
			body: NonNullable<RefundProcessRequest>,
		) =>
			settle(
				// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
				processRefund(rateLimiters) as DirectEndpoint,
				{
					body,
					params: { id: refundId },
					context,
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
					params: { id: approvalId },
					context,
					request: request(),
					asResponse: true,
				},
			);

		const refundRequest = (
			intentId: string,
			extra: Partial<RefundCreateRequest> = {},
		): Partial<RefundCreateRequest> => ({
			payment_intent_id: intentId,
			amount: 775,
			reason: RefundReason.REQUESTED_BY_CUSTOMER,
			actor: "ops-wanjiku",
			destination: DESTINATION,
			...extra,
		});

		const refundRow = async (refundId: string) => {
			const { rows } = await kit.pool.query(
				"select * from refunds where id = $1",
				[stripPrefix(refundId)],
			);
			return rows[0];
		};

		const attachedReference = async (refundId: string): Promise<string> => {
			const { rows } = await kit.pool.query<{ provider_receipt: string }>(
				"select provider_receipt from refunds where id = $1",
				[stripPrefix(refundId)],
			);
			return rows[0]?.provider_receipt ?? "";
		};

		const refundCount = async (intentId: string) => {
			const { rows } = await kit.pool.query<{ total: string }>(
				"select count(*) as total from refunds where payment_intent_id = $1",
				[stripPrefix(intentId)],
			);
			return Number(rows[0]?.total ?? 0);
		};

		const pendingApprovalFor = async (refundId: string) => {
			const { rows } = await kit.pool.query<{
				id: string;
				reasons: string[];
				action: string;
			}>(
				"select id, reasons, action from operator_approvals where object_id = $1 and status = 'pending'",
				[refundId],
			);
			return rows;
		};

		test("creates a PENDING refund of 775 USD cents on a Base intent that awaits the merchant's transfer", async () => {
			const intent = await seedPaidUsdcIntent(775);

			const created = await refund(refundRequest(intent.id));

			expect(created.status).toBe(201);
			expect(created.body).toMatchObject({
				status: "PENDING",
				amount: 775,
				currency: "USD",
				transfer_status: "awaiting_transfer",
				destination_override: false,
				provider_receipt: null,
			});
			expect(created.body?.destination).not.toBe(DESTINATION);
			const { rows } = await kit.pool.query<{
				payer_type: string;
				payer_identifier: string;
				payer_hash: string | null;
			}>(
				"select payer_type, payer_identifier, payer_hash from refunds where id = $1",
				[stripPrefix(created.body?.id ?? "")],
			);
			expect(rows).toEqual([
				{
					payer_type: "address",
					payer_identifier: DESTINATION,
					payer_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
				},
			]);
			const { rows: audits } = await kit.pool.query<{ actor_id: string }>(
				"select actor_id from audit_logs where object_type = 'refund'",
			);
			expect(audits.map((row) => row.actor_id)).toEqual(["ops-wanjiku"]);
		});

		test.each([
			[
				"destination_override",
				1_000,
				{ destination_override: true },
				["destination_override"],
			],
			["high value", 100_225, { amount: 100_000 }, ["high_value"]],
		])(
			"stores a refund that needs approval for %s as PENDING awaiting_approval and holds the in-flight slot and debit",
			async (_label, paid, extra, reasons) => {
				const intent = await seedPaidUsdcIntent(paid);

				const held = await refund(refundRequest(intent.id, extra));

				expect(held.status).toBe(202);
				expect(held.body).toMatchObject({
					status: "PENDING",
					transfer_status: "awaiting_approval",
				});
				const refundId = held.body?.id ?? "";
				expect(await pendingApprovalFor(refundId)).toEqual([
					expect.objectContaining({ action: "refund.transfer", reasons }),
				]);
				const overdrawn = await refund(
					refundRequest(intent.id, {
						amount: 226,
						destination_override: false,
					}),
				);
				expect(overdrawn).toMatchObject({
					status: 409,
					code: "REFUND_AMOUNT_EXCEEDS_PAYMENT",
				});
				const second = await refund(
					refundRequest(intent.id, { amount: 1, destination_override: false }),
				);
				expect(second).toMatchObject({
					status: 409,
					code: "REFUND_ALREADY_IN_FLIGHT",
				});
				expect(await refundCount(intent.id)).toBe(1);

				const [approval] = await pendingApprovalFor(refundId);
				const approved = await approve(
					`oap_${approval?.id ?? ""}`,
					"ops-otieno",
				);
				expect(approved.status).toBe(200);
				expect(await refundRow(refundId)).toMatchObject({
					status: "PENDING",
					transfer_status: "awaiting_transfer",
				});
			},
		);

		test("refuses to attach a transfer to a refund awaiting approval and writes nothing", async () => {
			const intent = await seedPaidUsdcIntent(775);
			const held = await refund(
				refundRequest(intent.id, { destination_override: true }),
			);
			const refundId = held.body?.id ?? "";
			const before = await refundRow(refundId);

			const refused = await attach(refundId, {
				external_transfer: { network: "base", reference: txHash() },
			});

			expect(refused).toMatchObject({
				status: 409,
				code: "REFUND_AWAITING_APPROVAL",
			});
			expect(await refundRow(refundId)).toEqual(before);
		});

		test.each([
			["destination", { destination: undefined }],
			["reason", { reason: undefined }],
		])(
			"answers 400 for a chain refund without %s and stores nothing",
			async (_param, extra) => {
				const intent = await seedPaidUsdcIntent(775);

				const refused = await refund(refundRequest(intent.id, extra));

				expect(refused).toMatchObject({
					status: 400,
					code: "VALIDATION_ERROR",
				});
				expect(await refundCount(intent.id)).toBe(0);
			},
		);

		test("answers 400 for a chain refund without an operator actor", async () => {
			const intent = await seedPaidUsdcIntent(775);

			const refused = await refund(
				refundRequest(intent.id, { actor: undefined }),
			);

			expect(refused).toMatchObject({
				status: 400,
				code: "OPERATOR_ACTOR_INVALID",
			});
			expect(await refundCount(intent.id)).toBe(0);
		});

		test("refuses the same transfer on a second refund with 409 PAYMENT_RECEIPT_ALREADY_USED", async () => {
			const first = await refund(
				refundRequest((await seedPaidUsdcIntent(775)).id),
			);
			const second = await refund(
				refundRequest((await seedPaidUsdcIntent(775)).id),
			);
			const hash = txHash();
			const transfer = {
				external_transfer: { network: "base", reference: hash },
			};

			const attached = await attach(first.body?.id ?? "", transfer);
			const secondBefore = await refundRow(second.body?.id ?? "");
			const reused = await attach(second.body?.id ?? "", transfer);

			expect(attached.status).toBe(200);
			expect(attached.body).toMatchObject({
				status: "PROCESSING",
				transfer_status: "checking",
				network: "base",
				provider_receipt: hash,
			});
			expect(reused).toMatchObject({
				status: 409,
				code: "PAYMENT_RECEIPT_ALREADY_USED",
			});
			expect(await refundRow(second.body?.id ?? "")).toEqual(secondBefore);
		});

		test("caps a balance refund by the customer's USD balance so it never goes negative", async () => {
			const intent = await seedPaidUsdcIntent(775, { balanceFunding: true });
			const writer = { apiVersion: VERSION };
			await creditBalance(
				kit.internalAdapter,
				kit.adapter,
				{
					customerId: intent.customer_id,
					type: "ADJUSTMENT",
					amount: 775,
					currency: Currency.USD,
				},
				writer,
			);
			await debitBalance(
				kit.internalAdapter,
				kit.adapter,
				{
					customerId: intent.customer_id,
					type: "ADJUSTMENT",
					amount: 500,
					currency: Currency.USD,
				},
				writer,
			);
			const balance = () =>
				readCustomerBalance(
					getAdapterOperations(kit.adapter),
					intent.customer_id,
					Currency.USD,
				);

			const refused = await refund(refundRequest(intent.id));
			expect(refused).toMatchObject({
				status: 409,
				code: "CUSTOMER_BALANCE_INSUFFICIENT",
			});
			expect(await balance()).toBe(275);
			expect(await refundCount(intent.id)).toBe(0);

			const created = await refund(refundRequest(intent.id, { amount: 275 }));
			expect(created.status).toBe(201);
			expect(created.body).toMatchObject({
				from_balance: true,
				payment_intent_id: intent.id,
			});
			expect(await balance()).toBe(0);
		});

		test("a failed refund audit rolls back settlement and the same provider result can be retried", async () => {
			const intent = await seedPaidUsdcIntent(775);
			const created = await refund(refundRequest(intent.id));
			const refundId = created.body?.id ?? "";
			await attach(refundId, {
				external_transfer: { network: "base", reference: txHash() },
			});
			const before = await refundRow(refundId);
			const reference = await attachedReference(refundId);
			const settle = (ctx: typeof context) =>
				recordRefundTransferOutcome(
					ctx,
					{
						refundId,
						reference,
						outcome: { kind: "verified", sentFrom: PAYER },
					},
					{ apiVersion: VERSION },
				);
			const failing = {
				...context,
				internalAdapter: {
					...context.internalAdapter,
					createAuditLog: async () => {
						throw new Error("audit unavailable");
					},
				},
			};
			await expect(settle(failing)).rejects.toThrow("audit unavailable");
			expect(await refundRow(refundId)).toEqual(before);
			expect((await settle(context)).refund.status).toBe("SUCCEEDED");
			const audits = await kit.pool.query(
				"select changes from audit_logs where object_id=$1 and object_type='refund'",
				[stripPrefix(refundId)],
			);
			expect(
				audits.rows.filter((row) => row.changes?.after?.status === "SUCCEEDED"),
			).toHaveLength(1);
		});
		test("writes nothing to a SUCCEEDED refund row after the move", async () => {
			const intent = await seedPaidUsdcIntent(775);
			const created = await refund(refundRequest(intent.id));
			const refundId = created.body?.id ?? "";
			await attach(refundId, {
				external_transfer: { network: "base", reference: txHash() },
			});

			const settled = await recordRefundTransferOutcome(
				context,
				{
					refundId,
					reference: await attachedReference(refundId),
					outcome: { kind: "verified", sentFrom: PAYER },
				},
				{ apiVersion: VERSION },
			);
			expect(settled.refund).toMatchObject({
				status: "SUCCEEDED",
				transfer_status: "verified",
			});
			const after = await refundRow(refundId);

			expect(
				await attach(refundId, {
					external_transfer: { network: "base", reference: txHash() },
				}),
			).toMatchObject({ status: 400, code: "REFUND_ALREADY_SUCCEEDED" });
			await expect(
				recordRefundTransferOutcome(
					context,
					{
						refundId,
						reference: await attachedReference(refundId),
						outcome: { kind: "verified", sentFrom: PAYER },
					},
					{ apiVersion: VERSION },
				),
			).rejects.toMatchObject({ statusCode: expect.anything() });
			await expect(
				kit.pool.query(
					"update refunds set review_reason = 'late' where id = $1",
					[stripPrefix(refundId)],
				),
			).rejects.toThrow(/guard=freeze/);
			expect(await refundRow(refundId)).toEqual(after);
		});

		const cancel = (refundId: string) =>
			settle(
				// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
				cancelRefund(rateLimiters) as DirectEndpoint,
				{
					body: {},
					params: { id: refundId },
					context,
					request: request(),
					asResponse: true,
				},
			);

		const reject = async (refundId: string) =>
			recordRefundTransferOutcome(
				context,
				{
					refundId,
					reference: await attachedReference(refundId),
					outcome: {
						kind: "rejected",
						error: paymentErrorForOwner(
							context.paymentRegistry,
							{ provider: "EVM" },
							"refund_initiation_failed",
							new Date(),
						),
					},
				},
				{ apiVersion: VERSION },
			);

		const attachedRefund = async (hash: string, paid = 775) => {
			const intent = await seedPaidUsdcIntent(paid);
			const created = await refund(refundRequest(intent.id));
			const refundId = created.body?.id ?? "";
			expect(
				(
					await attach(refundId, {
						external_transfer: { network: "base", reference: hash },
					})
				).status,
			).toBe(200);
			return { intent, refundId };
		};

		test("frees the transfer of a rejected refund once it is canceled, so another refund can attach it", async () => {
			const hash = txHash();
			const first = await attachedRefund(hash);
			await reject(first.refundId);

			expect((await cancel(first.refundId)).status).toBe(200);

			const second = await refund(
				refundRequest((await seedPaidUsdcIntent(775)).id),
			);
			const reattached = await attach(second.body?.id ?? "", {
				external_transfer: { network: "base", reference: hash },
			});
			expect(reattached.status).toBe(200);
			expect(reattached.body).toMatchObject({ provider_receipt: hash });
		});

		test("cancels a FAILED refund whose transfer another refund has attached since", async () => {
			const hash = txHash();
			const first = await attachedRefund(hash);
			await reject(first.refundId);
			const second = await refund(
				refundRequest((await seedPaidUsdcIntent(775)).id),
			);
			expect(
				(
					await attach(second.body?.id ?? "", {
						external_transfer: { network: "base", reference: hash },
					})
				).status,
			).toBe(200);

			const canceled = await cancel(first.refundId);

			expect(canceled.status).toBe(200);
			expect(canceled.body).toMatchObject({ status: "CANCELED" });
		});

		test("withdraws the pending refund.transfer approval when the refund is canceled", async () => {
			const intent = await seedPaidUsdcIntent(775);
			const held = await refund(
				refundRequest(intent.id, { destination_override: true }),
			);
			const refundId = held.body?.id ?? "";

			expect((await cancel(refundId)).status).toBe(200);

			expect(await pendingApprovalFor(refundId)).toEqual([]);
			const { rows } = await kit.pool.query<{
				status: string;
				decided_by: string;
			}>(
				"select status, decided_by from operator_approvals where object_id = $1",
				[refundId],
			);
			expect(rows).toEqual([
				{ status: "canceled", decided_by: REFUND_CANCELED_DECIDER },
			]);
		});

		test("treats an upper-case and a lower-case EVM hash as the same transfer", async () => {
			const hex = randomBytes(32).toString("hex");
			const first = await attachedRefund(`0x${hex.toUpperCase()}`);
			const second = await refund(
				refundRequest((await seedPaidUsdcIntent(775)).id),
			);
			const secondBefore = await refundRow(second.body?.id ?? "");

			const reused = await attach(second.body?.id ?? "", {
				external_transfer: { network: "base", reference: `0x${hex}` },
			});

			expect(await refundRow(first.refundId)).toMatchObject({
				provider_receipt: `0x${hex}`,
			});
			expect(reused).toMatchObject({
				status: 409,
				code: "PAYMENT_RECEIPT_ALREADY_USED",
			});
			expect(await refundRow(second.body?.id ?? "")).toEqual(secondBefore);
		});

		test("refuses a reference that is not an EVM transaction hash", async () => {
			const intent = await seedPaidUsdcIntent(775);
			const created = await refund(refundRequest(intent.id));

			const refused = await attach(created.body?.id ?? "", {
				external_transfer: { network: "base", reference: "0xabc" },
			});

			expect(refused).toMatchObject({ status: 400, code: "VALIDATION_ERROR" });
		});

		test("refuses to retry a FAILED refund after its invoice was voided and the payment returned to the balance", async () => {
			const intent = await seedPaidUsdcIntent(775, { invoiced: true });
			const created = await refund(refundRequest(intent.id));
			const refundId = created.body?.id ?? "";
			await attach(refundId, {
				external_transfer: { network: "base", reference: txHash() },
			});
			const first = { intent, refundId };
			const invoiceId = String(
				(
					await kit.pool.query<{ invoice_id: string }>(
						"select invoice_id from payment_intents where id = $1",
						[stripPrefix(intent.id)],
					)
				).rows[0]?.invoice_id,
			);
			const invoice = { id: invoiceId };
			await reject(first.refundId);
			await kit.pool.query(
				"update invoices set status = 'VOID', voided_at = now() where id = $1",
				[stripPrefix(invoice.id)],
			);
			await creditBalance(
				kit.internalAdapter,
				kit.adapter,
				{
					customerId: first.intent.customer_id,
					type: "ADJUSTMENT",
					amount: 775,
					currency: Currency.USD,
					invoiceId: invoice.id,
					idempotencyKey: `${INVOICE_VOID_PAID_RETURNED_KEY}:${stripPrefix(invoice.id)}:0`,
					metadata: { payment_intent_ids: stripPrefix(first.intent.id) },
				},
				{ apiVersion: VERSION },
			);
			const balanceRows = async () =>
				Number(
					(
						await kit.pool.query<{ total: string }>(
							"select count(*) as total from customer_balance_transactions where customer_id = $1",
							[stripPrefix(first.intent.customer_id)],
						)
					).rows[0]?.total ?? 0,
				);
			const before = await refundRow(first.refundId);
			const rowsBefore = await balanceRows();

			const retried = await attach(first.refundId, {
				external_transfer: { network: "base", reference: txHash() },
			});

			expect(retried).toMatchObject({
				status: 409,
				code: "REFUND_PAYMENT_RETURNED_TO_BALANCE",
			});
			expect(await refundRow(first.refundId)).toEqual(before);
			expect(await balanceRows()).toBe(rowsBefore);
		});

		test("revokes one-time benefit grants when a full USDC refund is verified", async () => {
			const hash = txHash();
			const intent = await seedPaidUsdcIntent(775);
			const benefit = await kit.internalAdapter.createBenefit({
				type: BenefitType.LICENSE_KEYS,
				name: "Pro plan license",
				slug: `pro-license-${randomUUID()}`,
				properties: {},
			});
			await grantBenefitsForPurchase(context, {
				customerId: intent.customer_id,
				benefitIds: [benefit.id],
				paymentIntentId: intent.id,
			});
			const created = await refund(refundRequest(intent.id));
			const refundId = created.body?.id ?? "";
			await attach(refundId, {
				external_transfer: { network: "base", reference: hash },
			});

			const settled = await recordRefundTransferOutcome(
				context,
				{
					refundId,
					reference: await attachedReference(refundId),
					outcome: { kind: "verified", sentFrom: PAYER },
				},
				{ apiVersion: VERSION },
			);

			expect(settled.revokedGrants).toHaveLength(1);
			const grants = await kit.internalAdapter.findBenefitGrantsByPaymentIntent(
				intent.id,
			);
			expect(grants.map((grant) => grant.status)).toEqual([
				BenefitGrantStatus.REVOKED,
			]);
		});

		test("clears failed_at when a retried refund's transfer is verified", async () => {
			const first = await attachedRefund(txHash());
			await reject(first.refundId);
			expect((await refundRow(first.refundId))?.failed_at).not.toBeNull();
			await attach(first.refundId, {
				external_transfer: { network: "base", reference: txHash() },
			});

			await recordRefundTransferOutcome(
				context,
				{
					refundId: first.refundId,
					reference: await attachedReference(first.refundId),
					outcome: { kind: "verified", sentFrom: PAYER },
				},
				{ apiVersion: VERSION },
			);

			expect(await refundRow(first.refundId)).toMatchObject({
				status: "SUCCEEDED",
				failed_at: null,
			});
		});

		test("ignores a result for the old reference of a re-attached refund", async () => {
			const oldReference = txHash();
			const first = await attachedRefund(oldReference);
			await reject(first.refundId);
			await attach(first.refundId, {
				external_transfer: { network: "base", reference: txHash() },
			});
			const before = await refundRow(first.refundId);

			await expect(
				recordRefundTransferOutcome(
					context,
					{
						refundId: first.refundId,
						reference: oldReference,
						outcome: { kind: "verified", sentFrom: PAYER },
					},
					{ apiVersion: VERSION },
				),
			).rejects.toMatchObject({ errorCode: "REFUND_ALREADY_PROCESSING" });

			expect(await refundRow(first.refundId)).toEqual(before);
		});

		test("leaves recorded refunds that wait on a transfer check out of the refund status sweep", async () => {
			const first = await attachedRefund(txHash());
			await kit.pool.query(
				"update refunds set updated_at = now() - interval '2 hours' where id = $1",
				[stripPrefix(first.refundId)],
			);

			const stale = await kit.internalAdapter.findStaleProcessingRefunds(
				new Date(),
				50,
				["EVM"],
			);

			expect(stale.map((row) => row.id)).not.toContain(first.refundId);
		});

		describe("refund destinations", () => {
			test("answers 202 for destination_override alone, stores a refund.transfer approval and moves no money", async () => {
				const intent = await seedPaidUsdcIntent(775);
				const ledgerBefore = await ledgerEntryCount();

				const held = await refund(
					refundRequest(intent.id, {
						destination: OTHER_DESTINATION,
						destination_override: true,
					}),
				);

				expect(held.status).toBe(202);
				expect(held.body).toMatchObject({
					status: "PENDING",
					transfer_status: "awaiting_approval",
					destination_override: true,
					network: null,
					provider_receipt: null,
					sent_from: null,
					screening_result: null,
					screened_at: null,
				});
				expect(await pendingApprovalFor(held.body?.id ?? "")).toEqual([
					expect.objectContaining({
						action: "refund.transfer",
						reasons: ["destination_override"],
					}),
				]);
				expect(await ledgerEntryCount()).toBe(ledgerBefore);
			});

			test("refuses a destination other than the paying address without destination_override and stores nothing", async () => {
				const intent = await seedPaidUsdcIntent(775);

				const refused = await refund(
					refundRequest(intent.id, { destination: OTHER_DESTINATION }),
				);

				expect(refused).toMatchObject({
					status: 400,
					code: "REFUND_DESTINATION_OVERRIDE_REQUIRED",
				});
				expect(await refundCount(intent.id)).toBe(0);
				expect(refused.message).toContain("is not the address that paid");
			});

			test("takes the paying address from the SETTLED receipt's sender when the attempt holds no payer", async () => {
				const intent = await seedPaidUsdcIntent(775, {
					receiptPayer: OTHER_DESTINATION.toLowerCase(),
				});

				const toAttemptsDefault = await refund(refundRequest(intent.id));
				expect(toAttemptsDefault).toMatchObject({
					status: 400,
					code: "REFUND_DESTINATION_OVERRIDE_REQUIRED",
				});

				const toSender = await refund(
					refundRequest(intent.id, { destination: OTHER_DESTINATION }),
				);
				expect(toSender.status).toBe(201);
				expect(toSender.body).toMatchObject({
					transfer_status: "awaiting_transfer",
					destination_override: false,
				});
			});

			test("says no paying address is on record when neither the receipt nor the attempt holds one", async () => {
				const intent = await seedPaidUsdcIntent(775, { receiptPayer: null });

				const refused = await refund(refundRequest(intent.id));

				expect(refused).toMatchObject({
					status: 400,
					code: "REFUND_DESTINATION_OVERRIDE_REQUIRED",
				});
				expect(refused.message).toContain("No paying address is on record");
				expect(await refundCount(intent.id)).toBe(0);
				expect(
					await refund(
						refundRequest(intent.id, { destination_override: true }),
					),
				).toMatchObject({ status: 202 });
			});

			test("proceeds without approval and stores no verdict when no screenTransfer hook is configured", async () => {
				const intent = await seedPaidUsdcIntent(775);

				const created = await refund(refundRequest(intent.id));

				expect(created.status).toBe(201);
				expect(created.body).toMatchObject({
					transfer_status: "awaiting_transfer",
					screening_result: null,
					screened_at: null,
				});
				expect(await pendingApprovalFor(created.body?.id ?? "")).toEqual([]);
			});

			test("screens the destination once and proceeds without approval on a clear verdict", async () => {
				const intent = await seedPaidUsdcIntent(775);
				const calls: Parameters<
					NonNullable<SenlyOptions["screenTransfer"]>
				>[0][] = [];

				const created = await refund(
					refundRequest(intent.id),
					screenedBy((input) => {
						calls.push(input);
						return "clear";
					}),
				);

				expect(created.status).toBe(201);
				expect(created.body).toMatchObject({
					transfer_status: "awaiting_transfer",
					screening_result: "clear",
				});
				expect(created.body?.screened_at).toEqual(expect.any(Number));
				expect(calls).toEqual([
					{
						kind: "refund_destination",
						network: "base",
						assetId: findEvmNetworkById("base")?.assets[0]?.id,
						address: DESTINATION.toLowerCase(),
						paymentIntentId: intent.id,
					},
				]);
				expect(await pendingApprovalFor(created.body?.id ?? "")).toEqual([]);
			});

			test("holds a USD 1,000 refund of an intent paid through a resolved receipt for approval and screens the paid asset", async () => {
				const usdc = findEvmNetworkById("base")?.assets[0];
				if (usdc === undefined)
					throw new Error("the registry has no Base USDC");
				const customer = await kit.internalAdapter.createCustomer({
					email: `resolved-${randomUUID()}@example.com`,
					first_name: "Achieng",
				});
				const hash = txHash();
				const receipt = await kit.internalAdapter.createPaymentReceipt({
					provider: "EVM",
					network: "base",
					asset_id: usdc.id,
					asset_amount: "1002250000",
					provider_transaction_id: hash,
					payment_reference: hash,
					amount: 100_225,
					currency: Currency.USD,
					provider_transaction_time: "20261128000000",
					occurred_at: Math.floor(Date.now() / 1000),
					account: PAYER,
					payer_phone_number: "",
					payer_type: "address",
					payer_identifier: DESTINATION.toLowerCase(),
					payer_is_masked: false,
					status: "UNMATCHED",
					raw: {},
				});
				await resolvePaymentReceipt(context, {
					receiptId: receipt.id,
					actor: "ops-otieno",
					action: "credit_customer",
					customerId: customer.id,
					note: "Transfer matched to the customer's support ticket",
				});
				const { rows } = await kit.pool.query<{
					payment_intent_id: string;
				}>(
					"select payment_intent_id from payment_attempts where receipt_id = $1",
					[stripPrefix(receipt.id)],
				);
				const intentId = addPrefix(
					"payment_intents",
					rows[0]?.payment_intent_id ?? "",
				);
				const calls: Parameters<
					NonNullable<SenlyOptions["screenTransfer"]>
				>[0][] = [];

				const held = await refund(
					refundRequest(intentId, { amount: 100_000 }),
					screenedBy((input) => {
						calls.push(input);
						return "clear";
					}),
				);

				expect(held.status).toBe(202);
				expect(held.body).toMatchObject({
					status: "PENDING",
					transfer_status: "awaiting_approval",
				});
				expect(await pendingApprovalFor(held.body?.id ?? "")).toEqual([
					expect.objectContaining({
						action: "refund.transfer",
						reasons: ["high_value"],
					}),
				]);
				expect(calls).toEqual([
					expect.objectContaining({ network: "base", assetId: usdc.id }),
				]);
			});

			test("holds a refund with a review verdict in awaiting_approval until another operator approves it", async () => {
				const intent = await seedPaidUsdcIntent(775);

				const held = await refund(
					refundRequest(intent.id),
					screenedBy(() => "review"),
				);
				const refundId = held.body?.id ?? "";

				expect(held.status).toBe(202);
				expect(await refundRow(refundId)).toMatchObject({
					status: "PENDING",
					transfer_status: "awaiting_approval",
					screening_result: "review",
					screened_at: expect.any(Date),
				});
				const [approval] = await pendingApprovalFor(refundId);
				expect(approval?.reasons).toEqual(["screening_review"]);
				expect(
					await attach(refundId, {
						external_transfer: { network: "base", reference: txHash() },
					}),
				).toMatchObject({ status: 409, code: "REFUND_AWAITING_APPROVAL" });

				expect(
					(await approve(`oap_${approval?.id ?? ""}`, "ops-otieno")).status,
				).toBe(200);
				expect(await refundRow(refundId)).toMatchObject({
					transfer_status: "awaiting_transfer",
				});
				expect(
					await attach(refundId, {
						external_transfer: { network: "base", reference: txHash() },
					}),
				).toMatchObject({ status: 200 });
			});

			test.each([
				[
					"throws",
					() => {
						throw new Error("screening provider is down");
					},
				],
				["answers with an unknown verdict", () => "maybe"],
				[
					"does not answer within 5 seconds",
					() => new Promise<never>(() => {}),
				],
			])(
				"holds the refund as screening_unavailable when screenTransfer %s",
				async (_label, screen) => {
					const intent = await seedPaidUsdcIntent(775);

					const held = await refund(
						refundRequest(intent.id),
						// SAFETY: the hook stands in for a merchant callback that misbehaves at runtime.
						screenedBy(screen as SenlyOptions["screenTransfer"]),
					);

					expect(held.status).toBe(202);
					expect(held.body).toMatchObject({
						transfer_status: "awaiting_approval",
						screening_result: "unavailable",
					});
					expect(await pendingApprovalFor(held.body?.id ?? "")).toEqual([
						expect.objectContaining({ reasons: ["screening_unavailable"] }),
					]);
				},
			);

			test("refuses a destination whose body shares the payer's first 4 and last 4 characters, even with destination_override", async () => {
				const intent = await seedPaidUsdcIntent(775);
				const lookAlike = evmAddress(
					`${PAYER_BODY.slice(0, 4)}${"0".repeat(32)}${PAYER_BODY.slice(-4)}`,
				);

				const refused = await refund(
					refundRequest(intent.id, {
						destination: lookAlike,
						destination_override: true,
					}),
				);

				expect(refused).toMatchObject({
					status: 400,
					code: "REFUND_DESTINATION_REFUSED",
					reason: "look_alike",
				});
				expect(await refundCount(intent.id)).toBe(0);
			});

			test.each([
				["only the first 4", `${PAYER_BODY.slice(0, 4)}${"1".repeat(36)}`],
				["only the last 4", `${"1".repeat(36)}${PAYER_BODY.slice(-4)}`],
				[
					"only 0x and the next 2 hex digits",
					`${PAYER_BODY.slice(0, 2)}${"5".repeat(34)}abcd`,
				],
			])(
				"accepts a destination that shares %s characters of the payer's address",
				async (_label, body) => {
					const intent = await seedPaidUsdcIntent(775);

					const held = await refund(
						refundRequest(intent.id, {
							destination: evmAddress(body),
							destination_override: true,
						}),
					);

					expect(held).toMatchObject({ status: 202, code: null });
				},
			);

			test.each([
				["an all-lower-case", "checksum", () => DESTINATION.toLowerCase()],
				[
					"a mis-cased",
					"checksum",
					() => "0x3c44CdDdB6a900fa2b585dd299e03d12FA4293BC",
				],
				["the zero address as", "zero_address", () => `0x${"0".repeat(40)}`],
				["a too-short", "invalid", () => "0x1234"],
				[
					"the USDC contract as",
					"token_contract",
					() =>
						toEip55Address(
							findEvmNetworkById("base")?.assets[0]?.canonicalAddress ?? "",
						),
				],
				[
					"the receiving account as",
					"receiving_account",
					() =>
						toEip55Address(
							context.paymentRegistry.router().byNetwork("base")?.network
								.accounts[0] ?? "",
						),
				],
			])(
				"refuses %s destination and stores nothing",
				async (_label, reason, destination) => {
					const intent = await seedPaidUsdcIntent(775);

					const refused = await refund(
						refundRequest(intent.id, {
							destination: destination(),
							destination_override: true,
						}),
					);

					expect(refused).toMatchObject({
						status: 400,
						code: "REFUND_DESTINATION_REFUSED",
						reason,
					});
					expect(await refundCount(intent.id)).toBe(0);
				},
			);
		});
	},
);
