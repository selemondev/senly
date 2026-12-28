import { setDefaultTimeout } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";

import {
	ApiError,
	EndpointError,
	ProviderUnavailableError,
} from "@senly/errors";
import { evm } from "@senly/provider/evm";
import {
	createEvmTwin,
	findEvmNetworkById,
	type StablecoinTwinTransfer,
} from "@senly/provider/stablecoins";
import {
	BenefitGrantStatus,
	CheckoutSessionStatus,
	BenefitType,
	Currency,
	PaymentIntentStatus,
	RefundReason,
	TestClockStatus,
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
import {
	createRefund,
	listRefunds,
	processRefund,
	retrieveRefund,
} from "@/core/api/routes/refunds";
import { grantBenefitsForPurchase } from "@/core/benefits/grant-service";
import { createProviderCircuitBreakers } from "@/core/circuit-breaker";
import { stripPrefix } from "@/core/db/utils";
import { refundPaymentForExpiredCheckoutSession } from "@/core/invoices/settle-invoice";
import type { PaymentProviderAdapter } from "@/core/payments/contract";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { REFUND_TRANSFER_NOT_FOUND_AFTER_MS } from "@/core/payments/refund-transfer-clock";
import { captureProviders } from "@/core/providers/configured";
import { refundCheckJobId } from "@/core/queue/queues/jobs";
import { createQueues } from "@/core/queue/queues/queue.config";
import {
	handleRefundCheck,
	requeueRecordedRefundChecks,
} from "@/core/queue/workers/neutral-refunds";
import type {
	CheckoutSessionResponse,
	RefundCreateRequest,
	RefundProcessRequest,
} from "@/core/schemas";
import { runTestClockAdvance } from "@/core/test-clocks/advance";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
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
const txHash = () => `0x${randomBytes(32).toString("hex")}`;

const answerSchema = z.looseObject({
	id: z.string(),
	status: z.string().optional(),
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

const unavailableLookups = (
	adapter: PaymentProviderAdapter,
): PaymentProviderAdapter => {
	const collect = adapter.collect;
	if (collect === undefined) throw new Error("the twin has no collect port");
	return {
		...adapter,
		collect: {
			...collect,
			lookup: async () => {
				throw new ProviderUnavailableError({ source: 0 });
			},
		},
	};
};

describe.skipIf(skip !== null)(
	"on-chain verification of recorded refund transfers (real PostgreSQL)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let restoreCatalog: (() => void) | undefined;
		let redis: TestRedis;
		let queues: InternalQueues;
		let registry: ProviderRegistry;
		let unavailableRegistry: ProviderRegistry;
		let context: PaymentContext;
		let unavailableContext: PaymentContext;
		let merchant: string;
		const chain: StablecoinTwinTransfer[] = [];
		const emitted: string[] = [];
		const failureStatusCodes: number[] = [];
		const base = findEvmNetworkById("base");
		const usdc = base?.assets.find((asset) => asset.symbol === "USDC");
		const emittedErrorSchema = z.looseObject({
			data: z.looseObject({
				error: z.looseObject({ statusCode: z.number() }).nullable(),
			}),
		});

		const contextWith = (options: {
			registry: ProviderRegistry;
			queues: InternalQueues | undefined;
			internalAdapter?: InternalAdapter;
		}) =>
			partialFake<PaymentContext>({
				options: partialFake<PaymentContext["options"]>({
					version: VERSION,
					testClocks: true,
				}),
				version: VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: options.internalAdapter ?? kit.internalAdapter,
				internalQueues: options.queues,
				runtimeEvents: partialFake<PaymentContext["runtimeEvents"]>({
					emit: <T extends { type: string }>(value: T) => {
						emitted.push(value.type);
						const parsed = emittedErrorSchema.safeParse(value);
						if (parsed.success && parsed.data.data.error !== null) {
							failureStatusCodes.push(parsed.data.data.error.statusCode);
						}
						return value;
					},
				}),
				plugins: [],
				pluginEvents: {},
				logger: partialFake<PaymentContext["logger"]>({
					info: () => {},
					warn: () => {},
					error: () => {},
				}),
				paymentRegistry: options.registry,
			});

		beforeAll(async () => {
			if (base === undefined) throw new Error("the registry has no Base");
			restoreCatalog = installCatalog(
				captureProviders({ providers: { evm: evm() }, mode: "test" }),
			);
			kit = await createTestDatabase();
			redis = await createTestRedis();
			queues = createQueues({
				connection: redis.connection,
				prefix: `refund-verify-${randomUUID()}`,
			});
			const twin = createEvmTwin({ networks: [base], transfers: chain });
			merchant = twin.describe().networks[0]?.accounts[0] ?? "";
			registry = new ProviderRegistry()
				.register(twin)
				.registerTwin(createEvmTwin({ networks: [base] }));
			unavailableRegistry = new ProviderRegistry().register(
				unavailableLookups(twin),
			);
			context = contextWith({ registry, queues });
			unavailableContext = contextWith({
				registry: unavailableRegistry,
				queues,
			});
		}, 120_000);

		afterAll(async () => {
			restoreCatalog?.();
			await Promise.all(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await redis?.teardown();
			await kit?.teardown();
			registry?.shutdown();
			unavailableRegistry?.shutdown();
		});

		beforeEach(async () => {
			await kit.reset();
			chain.length = 0;
			emitted.length = 0;
			failureStatusCodes.length = 0;
		});

		const mine = (
			transfer: Partial<StablecoinTwinTransfer> & { amount: bigint },
		): string => {
			if (usdc === undefined) throw new Error("the registry has no Base USDC");
			const txId = txHash();
			chain.push({
				network: "base",
				assetId: usdc.id,
				txId,
				eventIndex: 0,
				from: merchant,
				to: DESTINATION.toLowerCase(),
				blockRef: BigInt(chain.length + 10),
				blockTime: new Date(),
				status: "final",
				...transfer,
			});
			return txId;
		};

		const seedPaidUsdcIntent = async (amount: number, testClockId?: string) => {
			if (usdc === undefined) throw new Error("the registry has no Base USDC");
			const customer = await kit.internalAdapter.createCustomer({
				email: `refund-${randomUUID()}@example.com`,
				first_name: "Wanjiku",
				test_clock_id: testClockId,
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
				"update payment_attempts set status = 'SUCCEEDED', payer_type = 'address', payer_identifier = $2 where id = $1",
				[stripPrefix(attempt.id), DESTINATION.toLowerCase()],
			);
			const paidHash = txHash();
			await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{
					status: PaymentIntentStatus.SUCCEEDED,
					provider_transaction_id: paidHash,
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
				provider_reference: paidHash,
			});
			return intent;
		};

		const request = () =>
			new Request("https://merchant.example.com", { method: "POST" });

		const refund = (
			intentId: string,
			extra: Partial<RefundCreateRequest> = {},
		) =>
			settle(
				// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
				createRefund(rateLimiters) as DirectEndpoint,
				{
					body: {
						payment_intent_id: intentId,
						amount: 775,
						reason: RefundReason.REQUESTED_BY_CUSTOMER,
						actor: "ops-wanjiku",
						destination: DESTINATION,
						...extra,
					},
					headers: { "idempotency-key": randomUUID() },
					context,
					request: request(),
					asResponse: true,
				},
			);

		const process = (
			refundId: string,
			body: NonNullable<RefundProcessRequest>,
			on: PaymentContext = context,
		) =>
			settle(
				// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
				processRefund(rateLimiters) as DirectEndpoint,
				{
					body,
					params: { id: refundId },
					context: on,
					request: request(),
					asResponse: true,
				},
			);

		const attach = (
			refundId: string,
			reference: string,
			extra: Partial<NonNullable<RefundProcessRequest>> = {},
			on: PaymentContext = context,
		) =>
			process(
				refundId,
				{ external_transfer: { network: "base", reference }, ...extra },
				on,
			);

		const refundRow = async (refundId: string) => {
			const { rows } = await kit.pool.query(
				"select * from refunds where id = $1",
				[stripPrefix(refundId)],
			);
			return rows[0];
		};

		const createdRefund = async () => {
			const intent = await seedPaidUsdcIntent(775);
			const created = await refund(intent.id);
			expect(created.status).toBe(201);
			return { intent, refundId: created.body?.id ?? "" };
		};

		const runCheck = (refundId: string, on: PaymentContext = context) =>
			handleRefundCheck(
				{ refund_id: refundId, network: "base" },
				{
					context: on,
					adapter: kit.adapter,
					internalAdapter: kit.internalAdapter,
					apiVersion: VERSION,
					queues,
				},
			);

		const backdateClock = (
			refundId: string,
			notFoundAgoMs: number,
			checkedAgoMs: number,
		) =>
			kit.pool.query(
				"update refunds set transfer_not_found_since = now() - make_interval(secs => $2), transfer_checked_at = now() - make_interval(secs => $3) where id = $1",
				[stripPrefix(refundId), notFoundAgoMs / 1000, checkedAgoMs / 1000],
			);

		const checkJobState = async (refundId: string) => {
			const job = await queues.payment.getJob(refundCheckJobId(refundId));
			return job ? await job.getState() : null;
		};

		const readRefunds = async (
			endpoint: DirectEndpoint,
			input: Pick<DirectEndpointInput, "params" | "query">,
		) => {
			const response = await endpoint({
				...input,
				context,
				request: new Request("https://merchant.example.com"),
				asResponse: true,
			});
			if (!(response instanceof Response)) {
				throw new Error("the endpoint did not answer with a Response");
			}
			return response.json();
		};

		test("a final transfer of exactly 7.75 USDC to the destination succeeds the refund in the process request", async () => {
			const { refundId } = await createdRefund();
			const reference = mine({ amount: 7_750_000n });

			const processed = await attach(refundId, reference);

			expect(processed.status).toBe(200);
			expect(processed.body).toMatchObject({
				status: "SUCCEEDED",
				transfer_status: "verified",
				provider_receipt: reference,
			});
			expect(processed.body?.sent_from).not.toBe(merchant);
			const { rows } = await kit.pool.query<{ type: string }>(
				"select type from events where object_id = $1 order by created_at",
				[stripPrefix(refundId)],
			);
			expect(rows.map((row) => row.type)).toEqual(
				expect.arrayContaining(["refund.processing", "refund.succeeded"]),
			);
			expect(emitted).toEqual(
				expect.arrayContaining(["refund.processing", "refund.succeeded"]),
			);
		});

		test("holds a late payment of a removed guest as a recorded refund that a transfer to the paying address settles", async () => {
			const intent = await seedPaidUsdcIntent(775);
			await kit.pool.query(
				"update customers set deleted = true where id = $1",
				[stripPrefix(intent.customer_id)],
			);

			await refundPaymentForExpiredCheckoutSession(
				context,
				kit.internalAdapter,
				kit.adapter,
				partialFake<CheckoutSessionResponse>({
					id: `cs_${randomUUID()}`,
					status: CheckoutSessionStatus.EXPIRED,
					payment_intent_id: intent.id,
				}),
				{
					apiVersion: VERSION,
					requestId: "late-guest",
					providerAccountId: PAYER,
				},
			);

			const [held] = await kit.internalAdapter.findRefundsByPaymentIntent(
				intent.id,
			);
			expect(held).toMatchObject({
				amount: 775,
				status: "PENDING",
				transfer_status: "awaiting_transfer",
			});

			const reference = mine({ amount: 7_750_000n });
			const processed = await attach(held?.id ?? "", reference);

			expect(processed.status).toBe(200);
			expect(processed.body).toMatchObject({
				status: "SUCCEEDED",
				transfer_status: "verified",
				provider_receipt: reference,
			});
		});

		test("announces each benefit grant the verified refund revokes", async () => {
			const { intent, refundId } = await createdRefund();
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

			await attach(refundId, mine({ amount: 7_750_000n }));

			const grants = await kit.internalAdapter.findBenefitGrantsByPaymentIntent(
				intent.id,
			);
			expect(grants.map((grant) => grant.status)).toEqual([
				BenefitGrantStatus.REVOKED,
			]);
			expect(emitted).toContain("benefit_grant.revoked");
		});

		test("fails a transfer of 7.749999 USDC with details.field amount", async () => {
			const { refundId } = await createdRefund();

			const processed = await attach(refundId, mine({ amount: 7_749_999n }));

			expect(processed.body).toMatchObject({
				status: "FAILED",
				transfer_status: "rejected",
				last_error: {
					code: "refund_transfer_invalid",
					details: { field: "amount" },
				},
			});
			expect(emitted).toContain("refund.failed");
			expect(failureStatusCodes).toEqual([400]);
			const fieldOnRead = { last_error: { details: { field: "amount" } } };
			expect(
				await readRefunds(
					// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
					retrieveRefund(rateLimiters) as DirectEndpoint,
					{ params: { id: refundId } },
				),
			).toMatchObject(fieldOnRead);
			expect(
				await readRefunds(
					// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with this direct input shape.
					listRefunds(rateLimiters) as DirectEndpoint,
					{ query: { payment_intent_id: processed.body?.payment_intent_id } },
				),
			).toMatchObject({ data: [fieldOnRead] });
		});

		test.each([
			["destination", { to: OTHER_DESTINATION.toLowerCase() }],
			["source", { from: PAYER.toLowerCase() }],
		])("fails a transfer with the wrong %s", async (field, transfer) => {
			const { refundId } = await createdRefund();

			const processed = await attach(
				refundId,
				mine({ amount: 7_750_000n, ...transfer }),
			);

			expect(processed.body).toMatchObject({
				status: "FAILED",
				last_error: { details: { field } },
			});
		});

		test("refuses a transfer mined before the refund was created unless transfer_predates_refund is true", async () => {
			const early = new Date(Date.now() - 10 * 60_000);
			const first = await createdRefund();
			const refused = await attach(
				first.refundId,
				mine({ amount: 7_750_000n, blockTime: early }),
			);
			expect(refused.body).toMatchObject({
				status: "FAILED",
				last_error: {
					code: "refund_transfer_invalid",
					details: { field: "time" },
				},
			});

			const second = await createdRefund();
			const accepted = await attach(
				second.refundId,
				mine({ amount: 7_750_000n, blockTime: early }),
				{ transfer_predates_refund: true },
			);
			expect(accepted.body).toMatchObject({ status: "SUCCEEDED" });
		});

		test("accepts a transfer mined after the request but before the approval of a held refund", async () => {
			const intent = await seedPaidUsdcIntent(775);
			const held = await refund(intent.id, { destination_override: true });
			expect(held.status).toBe(202);
			const refundId = held.body?.id ?? "";
			await kit.pool.query(
				"update refunds set created_at = now() - interval '1 hour' where id = $1",
				[stripPrefix(refundId)],
			);
			const reference = mine({
				amount: 7_750_000n,
				blockTime: new Date(Date.now() - 30 * 60_000),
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

			const processed = await attach(refundId, reference);

			expect(processed.body).toMatchObject({ status: "SUCCEEDED" });
		});

		test("a pending lookup with seen transfers leaves the refund PROCESSING", async () => {
			const { refundId } = await createdRefund();
			const reference = mine({ amount: 7_750_000n, status: "pending" });

			const processed = await attach(refundId, reference);
			const checked = await runCheck(refundId);

			expect(processed.body).toMatchObject({
				status: "PROCESSING",
				transfer_status: "checking",
			});
			expect(checked).toMatchObject({ status: "pending" });
			expect(await refundRow(refundId)).toMatchObject({
				status: "PROCESSING",
				transfer_status: "checking",
				provider_metadata: {
					seen_transfers: [{ transaction: reference, amount: "7750000" }],
				},
			});
		});

		test("an unavailable lookup for longer than 24 hours does not fail the refund as not found", async () => {
			const { refundId } = await createdRefund();
			const processed = await attach(
				refundId,
				txHash(),
				{},
				unavailableContext,
			);
			expect(processed.body).toMatchObject({ status: "PROCESSING" });
			await backdateClock(
				refundId,
				REFUND_TRANSFER_NOT_FOUND_AFTER_MS * 2,
				REFUND_TRANSFER_NOT_FOUND_AFTER_MS * 2,
			);

			const checked = await runCheck(refundId, unavailableContext);

			expect(checked).toMatchObject({ status: "unavailable" });
			expect(await refundRow(refundId)).toMatchObject({
				status: "PROCESSING",
				transfer_status: "checking",
			});
		});

		test("pauses the 24 hour window while the network cannot be reached", async () => {
			const { refundId } = await createdRefund();
			const reference = txHash();
			expect((await attach(refundId, reference)).body).toMatchObject({
				status: "PROCESSING",
			});
			await backdateClock(
				refundId,
				REFUND_TRANSFER_NOT_FOUND_AFTER_MS + 60_000,
				REFUND_TRANSFER_NOT_FOUND_AFTER_MS + 60_000,
			);

			expect(await runCheck(refundId, unavailableContext)).toMatchObject({
				status: "unavailable",
			});
			expect(await runCheck(refundId)).toMatchObject({ status: "not_found" });

			expect(await refundRow(refundId)).toMatchObject({
				status: "PROCESSING",
				transfer_status: "checking",
			});
		});

		test("a reference not found for 24 hours fails the refund and can back a new refund", async () => {
			const first = await createdRefund();
			const reference = txHash();
			const processed = await attach(first.refundId, reference);
			expect(processed.body).toMatchObject({ status: "PROCESSING" });
			const { rows: clockRows } = await kit.pool.query<{
				transfer_not_found_since: Date | null;
			}>("select transfer_not_found_since from refunds where id = $1", [
				stripPrefix(first.refundId),
			]);
			expect(clockRows[0]?.transfer_not_found_since).not.toBeNull();

			await backdateClock(
				first.refundId,
				REFUND_TRANSFER_NOT_FOUND_AFTER_MS - 60_000,
				60_000,
			);
			expect(await runCheck(first.refundId)).toMatchObject({
				status: "not_found",
			});

			await backdateClock(
				first.refundId,
				REFUND_TRANSFER_NOT_FOUND_AFTER_MS,
				60_000,
			);
			expect(await runCheck(first.refundId)).toMatchObject({
				status: "settled",
			});
			expect(await refundRow(first.refundId)).toMatchObject({
				status: "FAILED",
				transfer_status: "missing",
				last_error: { code: "refund_transfer_not_found" },
			});

			const second = await createdRefund();
			const reused = await attach(second.refundId, reference);
			expect(reused.status).toBe(200);
		});

		test("refuses to attach a transfer when no queue is configured and writes nothing", async () => {
			const { refundId } = await createdRefund();
			const before = await refundRow(refundId);

			const refused = await attach(
				refundId,
				mine({ amount: 7_750_000n }),
				{},
				contextWith({ registry, queues: undefined }),
			);

			expect(refused).toMatchObject({
				status: 503,
				code: "SERVICE_UNAVAILABLE",
			});
			expect(await refundRow(refundId)).toEqual(before);
		});

		test("keeps the refund checking when its check cannot be queued, and the sweep queues and settles it", async () => {
			const { refundId } = await createdRefund();
			const reference = txHash();
			const brokenQueues = partialFake<InternalQueues>({
				payment: partialFake<InternalQueues["payment"]>({
					add: async () => {
						throw new Error("Redis refused the job");
					},
				}),
			});

			const processed = await attach(
				refundId,
				reference,
				{},
				contextWith({ registry, queues: brokenQueues }),
			);

			expect(processed.body).toMatchObject({
				status: "PROCESSING",
				transfer_status: "checking",
			});
			expect(await checkJobState(refundId)).toBeNull();
			expect(
				await requeueRecordedRefundChecks(
					{ context, internalAdapter: kit.internalAdapter },
					queues,
					50,
				),
			).toBe(1);
			expect(await checkJobState(refundId)).toBe("delayed");
			mine({ amount: 7_750_000n, txId: reference });
			expect(await runCheck(refundId)).toMatchObject({ status: "settled" });
			expect(await refundRow(refundId)).toMatchObject({
				status: "SUCCEEDED",
				transfer_status: "verified",
			});
		});

		test("checks a test-clock refund on the clock's time, and advancing the clock fails it as not found", async () => {
			const frozen = new Date("2031-03-01T09:00:00.000Z");
			const clock = await kit.internalAdapter.createTestClock({
				name: `refund-verify-${randomUUID()}`,
				frozen_time: frozen,
			});
			const intent = await seedPaidUsdcIntent(775, clock.id);
			const created = await refund(intent.id);
			const refundId = created.body?.id ?? "";

			const processed = await attach(refundId, txHash());

			expect(processed.body).toMatchObject({
				status: "PROCESSING",
				transfer_status: "checking",
				test_clock_id: clock.id,
			});
			expect(await refundRow(refundId)).toMatchObject({
				transfer_not_found_since: frozen,
				transfer_checked_at: frozen,
			});
			expect(await checkJobState(refundId)).toBeNull();

			const advancing = await kit.internalAdapter.transitionTestClock(
				clock.id,
				[TestClockStatus.READY],
				{
					status: TestClockStatus.ADVANCING,
					advance_target: new Date(
						frozen.getTime() + REFUND_TRANSFER_NOT_FOUND_AFTER_MS + 60_000,
					),
					failure: null,
				},
			);
			expect(advancing?.status).toBe("ADVANCING");
			await runTestClockAdvance(
				{
					context,
					adapter: kit.adapter,
					internalAdapter: kit.internalAdapter,
					queues,
					apiVersion: VERSION,
					breakers: createProviderCircuitBreakers(),
				},
				clock.id,
			);

			expect(
				(await kit.internalAdapter.findTestClockById(clock.id))?.status,
			).toBe("READY");
			expect(await refundRow(refundId)).toMatchObject({
				status: "FAILED",
				transfer_status: "missing",
				last_error: { code: "refund_transfer_not_found" },
			});
		});

		test("a check that throws in the process request leaves the queued job to settle the refund", async () => {
			const { refundId } = await createdRefund();
			const reference = mine({ amount: 7_750_000n });
			const throwingAdapter: InternalAdapter = Object.assign(
				Object.create(kit.internalAdapter),
				{
					findRefundTransferClock: async () => {
						throw new Error("the database dropped the connection");
					},
				},
			);

			const processed = await attach(
				refundId,
				reference,
				{},
				contextWith({ registry, queues, internalAdapter: throwingAdapter }),
			);

			expect(processed.body).toMatchObject({
				status: "PROCESSING",
				transfer_status: "checking",
			});
			expect(await checkJobState(refundId)).toBe("delayed");
			expect(await runCheck(refundId)).toMatchObject({ status: "settled" });
			expect(await refundRow(refundId)).toMatchObject({
				status: "SUCCEEDED",
			});
		});

		test("the refund sweep restores a lost check job and the restored job settles the refund", async () => {
			const { refundId } = await createdRefund();
			const reference = txHash();
			await attach(refundId, reference);
			await backdateClock(refundId, REFUND_TRANSFER_NOT_FOUND_AFTER_MS, 60_000);
			await queues.payment.remove(refundCheckJobId(refundId));
			expect(await checkJobState(refundId)).toBeNull();

			const requeued = await requeueRecordedRefundChecks(
				{ context, internalAdapter: kit.internalAdapter },
				queues,
				50,
			);

			expect(requeued).toBe(1);
			expect(await checkJobState(refundId)).toBe("delayed");
			expect(
				await requeueRecordedRefundChecks(
					{ context, internalAdapter: kit.internalAdapter },
					queues,
					50,
				),
			).toBe(0);
			expect(await runCheck(refundId)).toMatchObject({ status: "settled" });
			expect(await refundRow(refundId)).toMatchObject({
				status: "FAILED",
				transfer_status: "missing",
			});
		});

		test("a reverted transfer fails the refund", async () => {
			const { refundId } = await createdRefund();

			const processed = await attach(
				refundId,
				mine({ amount: 7_750_000n, status: "reverted" }),
			);

			expect(processed.body).toMatchObject({
				status: "FAILED",
				transfer_status: "rejected",
				last_error: { code: "refund_transfer_reverted" },
			});
		});
	},
);
