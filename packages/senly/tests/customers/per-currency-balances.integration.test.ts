import { randomUUID } from "node:crypto";

import { ApiError } from "@senly/errors";
import {
	CollectionMethod,
	Currency,
	InvoiceStatus,
	PayoutStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { evaluateAgentAuthorizationPolicy } from "@/core/agents/commerce";
import { toCallError } from "@/core/api";
import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { createPayout } from "@/core/api/routes/payouts";
import { runWithClock } from "@/core/context/clock";
import { runWithTransaction } from "@/core/context/transaction";
import {
	applyBalanceOnFinalize,
	applyBalanceToInvoice,
	applyBalanceToOpenInvoices,
	creditBalance,
	debitBalance,
	readCustomerBalance,
} from "@/core/customer-balance";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { creditPaymentReceipt } from "@/core/payments/credit-payment-receipt";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters, RedisClient } from "@/core/types/redis";
import { darajaFixtureEnv, darajaRegistryFactory } from "@/test-support/daraja";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";
import { partialFake } from "@/test-support/partial-fake";
import { payoutSecret } from "@/test-support/payout-registry";

const createTestPaymentRegistry = await darajaRegistryFactory({
	...darajaFixtureEnv(),
	DARAJA_B2C_INITIATOR_NAME: "sender",
	DARAJA_B2C_SECURITY_CREDENTIAL: "test-credential",
});

const WRITER = { apiVersion: "2026-11-26", requestId: "req_per_currency" };

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"per-currency balances, conditional debits, drift guard and payout daily limit lock on %s",
	(engine) => {
		let db: MigratedDatabase;
		const paymentRegistry = createTestPaymentRegistry();
		let internalAdapter: ReturnType<typeof createInternalAdapter>;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout([]));
			internalAdapter = createInternalAdapter(db.adapter, {
				paymentRegistry: () => paymentRegistry,
				instanceSecret: payoutSecret,
			});
			await internalAdapter.ensureInvoiceNumberSequence();
		}, 300_000);

		afterAll(async () => {
			paymentRegistry.shutdown();
			await db?.teardown();
		}, 60_000);

		let phoneCounter = 0;
		const nextPhone = () => {
			phoneCounter += 1;
			return `+2547${String(40_000_000 + phoneCounter).slice(-8)}`;
		};

		const seedCustomer = () =>
			internalAdapter.createCustomer({
				email: `pcb-${randomUUID()}@example.com`,
				first_name: "Wanjiku",
				phone_number: nextPhone(),
			});

		it("gives exactly one winner for two concurrent draws of a whole KES 1,500 balance", async () => {
			const customer = await seedCustomer();
			await creditBalance(
				internalAdapter,
				db.adapter,
				{
					customerId: customer.id,
					type: "ADJUSTMENT",
					amount: 150_000,
					currency: Currency.KES,
					idempotencyKey: `seed-${randomUUID()}`,
				},
				WRITER,
			);

			const results = await Promise.allSettled([
				debitBalance(
					internalAdapter,
					db.adapter,
					{
						customerId: customer.id,
						type: "ADJUSTMENT",
						amount: 150_000,
						currency: Currency.KES,
						idempotencyKey: `draw-a-${randomUUID()}`,
					},
					WRITER,
				),
				debitBalance(
					internalAdapter,
					db.adapter,
					{
						customerId: customer.id,
						type: "ADJUSTMENT",
						amount: 150_000,
						currency: Currency.KES,
						idempotencyKey: `draw-b-${randomUUID()}`,
					},
					WRITER,
				),
			]);

			const won = results.filter((r) => r.status === "fulfilled");
			const lost = results.filter(
				(r): r is PromiseRejectedResult => r.status === "rejected",
			);
			expect(won).toHaveLength(1);
			expect(lost).toHaveLength(1);
			const lostError = lost[0]?.reason;
			expect(lostError).toBeInstanceOf(ApiError);
			if (!(lostError instanceof ApiError)) {
				throw new Error("Expected ApiError");
			}
			expect(lostError.errorCode).toBe("CUSTOMER_BALANCE_INSUFFICIENT");

			const remaining = await readCustomerBalance(
				getAdapterOperations(db.adapter),
				stripPrefix(customer.id),
				Currency.KES,
			);
			expect(remaining).toBe(0);
			expect(await checkLedgerConservation(db.adapter)).toEqual([]);
		});

		it("gives exactly one winner for two concurrent payouts that together pass the daily limit", async () => {
			const firstCustomer = await seedCustomer();
			const secondCustomer = await seedCustomer();
			const values = new Map<string, unknown>();
			const redis = partialFake<RedisClient>({
				async get(key: string) {
					const stored = values.get(key);
					// SAFETY: test-only in-memory Redis fake echoes back the exact value written for this key.
					return (stored ?? null) as never;
				},
				async set<T>(key: string, value: T) {
					values.set(key, value);
				},
			});
			const passthrough = createPaymentMiddleware(async () => ({}));
			const rateLimiters = partialFake<RateLimiters>({
				read: passthrough,
				create: passthrough,
				update: passthrough,
				delete: passthrough,
			});
			const context = partialFake<PaymentContext & { requestId: string }>({
				options: {
					version: "2026-11-26",
					redis,
					payouts: {
						dailyLimit: [{ amount: 5_000, currency: Currency.KES }],
					},
				},
				version: "2026-11-26",
				appName: "TestApp",
				baseURL: "https://example.com",
				tunnelURL: "",
				adapter: db.adapter,
				internalAdapter,
				paymentRegistry,
				secret: payoutSecret,
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "payout-race",
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			});
			const endpoint = createPayout(rateLimiters);

			const invokePayout = (customerId: string, key: string) =>
				endpoint({
					body: {
						customer_id: customerId,
						amount: 3_000,
						currency: Currency.KES,
						from_balance: false,
					},
					request: new Request("https://example.com/payouts", {
						method: "POST",
						headers: { "idempotency-key": key },
					}),
					context,
				});

			const results = await Promise.allSettled([
				invokePayout(firstCustomer.id, `race-payout-1-${randomUUID()}`),
				invokePayout(secondCustomer.id, `race-payout-2-${randomUUID()}`),
			]);

			const won = results.filter((r) => r.status === "fulfilled");
			const lost = results.filter(
				(r): r is PromiseRejectedResult => r.status === "rejected",
			);
			expect(won).toHaveLength(1);
			expect(lost).toHaveLength(1);
			const lostCause = toCallError(lost[0]?.reason);
			expect(lostCause).toBeInstanceOf(ApiError);
			if (!(lostCause instanceof ApiError)) {
				throw new Error("Expected ApiError");
			}
			expect(lostCause.errorCode).toBe("PAYOUT_DAILY_LIMIT_EXCEEDED");

			const committed = await internalAdapter.sumPayoutAmountSince(
				new Date(Date.now() - 24 * 60 * 60_000),
				[PayoutStatus.PENDING, PayoutStatus.PROCESSING, PayoutStatus.SUCCEEDED],
				Currency.KES,
			);
			expect(committed).toBe(3_000);
		});

		it("keeps credits spendable when the clock repeats a millisecond or moves backwards", async () => {
			const customer = await seedCustomer();
			const start = Date.parse("2030-01-01T00:00:00Z");
			const adjust = (offset: number, amount: number) =>
				runWithClock(
					{ testClockId: null, now: () => new Date(start + offset) },
					() =>
						(amount > 0 ? creditBalance : debitBalance)(
							internalAdapter,
							db.adapter,
							{
								customerId: customer.id,
								type: "ADJUSTMENT",
								amount: Math.abs(amount),
								currency: Currency.KES,
								idempotencyKey: randomUUID(),
							},
							WRITER,
						),
				);

			await adjust(0, 10_000);
			const second = await adjust(-1, 2_000);
			expect(second.transaction.ending_balance).toBe(12_000);
			const credit = await adjust(3_000, 500);
			expect(credit.transaction.ending_balance).toBe(12_500);
			const firstDebit = await adjust(3_000, -10_000);
			expect(firstDebit.transaction.ending_balance).toBe(2_500);
			const debit = await adjust(-60_000, -2_500);
			expect(debit.transaction.ending_balance).toBe(0);
			expect(
				await readCustomerBalance(
					getAdapterOperations(db.adapter),
					stripPrefix(customer.id),
					Currency.KES,
				),
			).toBe(0);
			expect(await checkLedgerConservation(db.adapter)).toEqual([]);
		});

		it.each([
			["1 ms backward", -1],
			["1 second backward", -1_000],
			["60 seconds backward", -60_000],
			["equal timestamp", 0],
		] as const)(
			"agrees across ledger, stored balance and latest running balance for three Paybill credits with clock %s and pays a KES 100 invoice once",
			async (_, secondOffsetMs) => {
				const customer = await seedCustomer();
				const rawCustomerId = stripPrefix(customer.id);
				const baseMs = Date.parse("2030-06-01T10:00:00.000Z");

				const paybillCredit = async (offsetMs: number, amount: number) =>
					runWithClock(
						{ testClockId: null, now: () => new Date(baseMs + offsetMs) },
						async () => {
							const receiptCode = `PB${randomUUID().replaceAll("-", "").slice(0, 10).toUpperCase()}`;
							const receipt = await internalAdapter.createPaymentReceipt({
								provider: "daraja",
								network: "mpesa",
								asset_id: "KES",
								asset_amount: String(amount),
								provider_transaction_id: receiptCode,
								payment_reference: `ACC-${rawCustomerId.slice(0, 8)}`,
								amount,
								currency: Currency.KES,
								provider_transaction_time: "20300601100000",
								occurred_at: Math.floor((baseMs + offsetMs) / 1000),
								account: "174379",
								payer_phone_number: "+254700000101",
								normalized_payer_phone_number: "+254700000101",
								payer_type: "phone",
								payer_identifier: "+254700000101",
								payer_is_masked: false,
								status: "UNMATCHED",
								raw: {
									TransID: receiptCode,
									TransAmount: String(amount / 100),
									BillRefNumber: `ACC-${rawCustomerId.slice(0, 8)}`,
									status_query: { status: "confirmed" },
								},
							});
							return creditPaymentReceipt(
								internalAdapter,
								db.adapter,
								{ receiptId: receipt.id, customerId: customer.id },
								WRITER,
							);
						},
					);

				const first = await paybillCredit(0, 10_000);
				const second = await paybillCredit(secondOffsetMs, 2_000);
				const third = await paybillCredit(
					secondOffsetMs === 0 ? 0 : secondOffsetMs + 500,
					500,
				);

				expect(first.created).toBe(true);
				expect(second.created).toBe(true);
				expect(third.created).toBe(true);

				const ops = getAdapterOperations(db.adapter);
				const creditsBefore = await ops.findAll(
					"customer_balance_transactions",
					[
						{ field: "customer_id", value: rawCustomerId },
						{ field: "currency", value: Currency.KES },
					],
					{ sortBy: { field: "created_at", direction: "asc" } },
				);
				expect(
					creditsBefore.map((row) => [
						Number(row.amount),
						Number(row.ending_balance),
					]),
				).toEqual([
					[10_000, 10_000],
					[2_000, 12_000],
					[500, 12_500],
				]);
				expect(
					await readCustomerBalance(ops, rawCustomerId, Currency.KES),
				).toBe(12_500);
				const [latestBefore] = await ops.findMany(
					"customer_balance_transactions",
					[
						{ field: "customer_id", value: rawCustomerId },
						{ field: "currency", value: Currency.KES },
					],
					{ limit: 1, sortBy: { field: "created_at", direction: "desc" } },
				);
				expect(Number(latestBefore?.ending_balance)).toBe(12_500);
				expect(await checkLedgerConservation(db.adapter)).toEqual([]);
				const beforeIdsAndBalances = creditsBefore.map((row) => [
					String(row.id),
					Number(row.ending_balance),
				]);

				const draft = await internalAdapter.createInvoice({
					customer_id: customer.id,
					currency: Currency.KES,
					collection_method: CollectionMethod.SEND_INVOICE,
				});
				await internalAdapter.createInvoiceItem({
					invoice_id: stripPrefix(draft.id),
					currency: Currency.KES,
					description: "KES 100 service",
					quantity: 1,
					unit_amount: 10_000,
				});
				const finalized = await runWithTransaction(db.adapter, () =>
					internalAdapter.finalizeInvoice(stripPrefix(draft.id), undefined, {
						balance: {
							apiVersion: WRITER.apiVersion,
							requestId: WRITER.requestId,
							events: [],
						},
					}),
				);
				expect(finalized).toMatchObject({
					status: InvoiceStatus.PAID,
					total: 10_000,
					amount_paid: 10_000,
					balance_applied: 10_000,
					amount_due: 0,
				});

				expect(
					await readCustomerBalance(ops, rawCustomerId, Currency.KES),
				).toBe(2_500);
				const allMovements = await ops.findAll(
					"customer_balance_transactions",
					[
						{ field: "customer_id", value: rawCustomerId },
						{ field: "currency", value: Currency.KES },
					],
					{ sortBy: { field: "created_at", direction: "asc" } },
				);
				expect(
					allMovements
						.slice(0, 3)
						.map((row) => [String(row.id), Number(row.ending_balance)]),
				).toEqual(beforeIdsAndBalances);
				expect(
					allMovements.map((row) => [
						Number(row.amount),
						Number(row.ending_balance),
					]),
				).toEqual([
					[10_000, 10_000],
					[2_000, 12_000],
					[500, 12_500],
					[-10_000, 2_500],
				]);
				const [latestAfter] = await ops.findMany(
					"customer_balance_transactions",
					[
						{ field: "customer_id", value: rawCustomerId },
						{ field: "currency", value: Currency.KES },
					],
					{ limit: 1, sortBy: { field: "created_at", direction: "desc" } },
				);
				expect(Number(latestAfter?.ending_balance)).toBe(2_500);
				expect(await checkLedgerConservation(db.adapter)).toEqual([]);
			},
		);

		it("refuses the next debit with CUSTOMER_BALANCE_DRIFT when the cache is edited by hand and writes nothing", async () => {
			const customer = await seedCustomer();
			const rawId = stripPrefix(customer.id);
			await creditBalance(
				internalAdapter,
				db.adapter,
				{
					customerId: customer.id,
					type: "ADJUSTMENT",
					amount: 10_000,
					currency: Currency.KES,
					idempotencyKey: `drift-seed-${randomUUID()}`,
				},
				WRITER,
			);

			const ops = getAdapterOperations(db.adapter);
			const txBefore = await ops.count("customer_balance_transactions", [
				{ field: "customer_id", value: rawId },
			]);
			const eventsBefore = await ops.count("events", [
				{ field: "object_type", value: "customer_balance_transaction" },
			]);

			await ops.update(
				"customer_balances",
				[
					{ field: "customer_id", value: rawId },
					{ field: "currency", value: Currency.KES },
				],
				{ balance: 10_500 },
			);

			let caught: unknown;
			try {
				await debitBalance(
					internalAdapter,
					db.adapter,
					{
						customerId: customer.id,
						type: "ADJUSTMENT",
						amount: 5_000,
						currency: Currency.KES,
						idempotencyKey: `drift-debit-${randomUUID()}`,
					},
					WRITER,
				);
			} catch (error) {
				caught = error;
			}
			expect(caught).toBeInstanceOf(ApiError);
			if (!(caught instanceof ApiError)) {
				throw new Error("Expected ApiError");
			}
			expect(caught.errorCode).toBe("CUSTOMER_BALANCE_DRIFT");
			expect(Number(caught.statusCode)).toBe(500);

			expect(
				await ops.count("customer_balance_transactions", [
					{ field: "customer_id", value: rawId },
				]),
			).toBe(txBefore);
			expect(
				await ops.count("events", [
					{ field: "object_type", value: "customer_balance_transaction" },
				]),
			).toBe(eventsBefore);
			expect(await readCustomerBalance(ops, rawId, Currency.KES)).toBe(10_500);

			const creditResult = await creditBalance(
				internalAdapter,
				db.adapter,
				{
					customerId: customer.id,
					type: "ADJUSTMENT",
					amount: 2_000,
					currency: Currency.KES,
					idempotencyKey: `drift-credit-${randomUUID()}`,
				},
				WRITER,
			);
			expect(creditResult.created).toBe(true);
			expect(creditResult.transaction.ending_balance).toBe(12_000);
			expect(await readCustomerBalance(ops, rawId, Currency.KES)).toBe(12_500);

			await expect(
				debitBalance(
					internalAdapter,
					db.adapter,
					{
						customerId: customer.id,
						type: "ADJUSTMENT",
						amount: 1_000,
						currency: Currency.KES,
						idempotencyKey: `drift-debit-after-credit-${randomUUID()}`,
					},
					WRITER,
				),
			).rejects.toMatchObject({
				errorCode: "CUSTOMER_BALANCE_DRIFT",
			});

			await ops.update(
				"customer_balances",
				[
					{ field: "customer_id", value: rawId },
					{ field: "currency", value: Currency.KES },
				],
				{ balance: 12_000 },
			);

			const repairedDebit = await debitBalance(
				internalAdapter,
				db.adapter,
				{
					customerId: customer.id,
					type: "ADJUSTMENT",
					amount: 1_000,
					currency: Currency.KES,
					idempotencyKey: `drift-debit-repaired-${randomUUID()}`,
				},
				WRITER,
			);
			expect(repairedDebit.created).toBe(true);
			expect(repairedDebit.transaction.ending_balance).toBe(11_000);
			expect(await readCustomerBalance(ops, rawId, Currency.KES)).toBe(11_000);
		});

		it("reports two balanceRederivation findings naming each customer when one is +500 and another -500", async () => {
			const high = await seedCustomer();
			const low = await seedCustomer();
			const highId = stripPrefix(high.id);
			const lowId = stripPrefix(low.id);

			for (const customer of [high, low]) {
				await creditBalance(
					internalAdapter,
					db.adapter,
					{
						customerId: customer.id,
						type: "ADJUSTMENT",
						amount: 10_000,
						currency: Currency.KES,
						idempotencyKey: `rederiv-${randomUUID()}`,
					},
					WRITER,
				);
			}

			const ops = getAdapterOperations(db.adapter);
			await ops.update(
				"customer_balances",
				[
					{ field: "customer_id", value: highId },
					{ field: "currency", value: Currency.KES },
				],
				{ balance: 10_500 },
			);
			await ops.update(
				"customer_balances",
				[
					{ field: "customer_id", value: lowId },
					{ field: "currency", value: Currency.KES },
				],
				{ balance: 9_500 },
			);

			const violations = (await checkLedgerConservation(db.adapter)).filter(
				(violation) => violation.invariant === "I25_BALANCE_REDERIVATION",
			);
			const byCustomer = new Map(
				violations.map((violation) => [
					String(violation.evidence.customerId),
					violation,
				]),
			);
			expect(byCustomer.get(highId)?.evidence).toMatchObject({
				customerId: highId,
				currency: "KES",
				cachedBalance: 10_500,
				derivedBalance: 10_000,
				difference: 500,
			});
			expect(byCustomer.get(lowId)?.evidence).toMatchObject({
				customerId: lowId,
				currency: "KES",
				cachedBalance: 9_500,
				derivedBalance: 10_000,
				difference: -500,
			});

			await ops.update(
				"customer_balances",
				[
					{ field: "customer_id", value: highId },
					{ field: "currency", value: Currency.KES },
				],
				{ balance: 10_000 },
			);
			await ops.update(
				"customer_balances",
				[
					{ field: "customer_id", value: lowId },
					{ field: "currency", value: Currency.KES },
				],
				{ balance: 10_000 },
			);
		});

		it("keeps a customer's USD balance and open KES invoice unchanged across all balance draw paths", async () => {
			const customer = await seedCustomer();
			const rawCustomerId = stripPrefix(customer.id);

			await creditBalance(
				internalAdapter,
				db.adapter,
				{
					customerId: customer.id,
					type: "ADJUSTMENT",
					amount: 2_000,
					currency: Currency.USD,
					idempotencyKey: `usd-credit-${randomUUID()}`,
				},
				WRITER,
			);

			const draft = await internalAdapter.createInvoice({
				customer_id: customer.id,
				currency: Currency.KES,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			await internalAdapter.createInvoiceItem({
				invoice_id: draft.id,
				description: "Pro plan",
				unit_amount: 150_000,
				quantity: 1,
				currency: Currency.KES,
			});
			const finalized = await internalAdapter.finalizeInvoice(
				stripPrefix(draft.id),
			);
			expect(finalized?.status).toBe(InvoiceStatus.OPEN);

			const onFinalize = await applyBalanceOnFinalize(
				internalAdapter,
				db.adapter,
				{ invoiceId: stripPrefix(draft.id) },
				WRITER,
			);
			expect(onFinalize).toBeNull();

			const onOpen = await applyBalanceToOpenInvoices(
				internalAdapter,
				db.adapter,
				{ customerId: rawCustomerId },
				WRITER,
			);
			expect(onOpen.applications).toEqual([]);

			const onRequest = await applyBalanceToInvoice(
				internalAdapter,
				db.adapter,
				{
					invoiceId: stripPrefix(draft.id),
					onPaymentInProgress: "throw",
				},
				WRITER,
			);
			expect(onRequest.applied).toBe(0);

			const invoiceAfter = await internalAdapter.findInvoiceById(draft.id);
			expect(invoiceAfter?.status).toBe(InvoiceStatus.OPEN);
			expect(invoiceAfter?.amount_paid).toBe(0);
			expect(invoiceAfter?.amount_due).toBe(150_000);
			expect(invoiceAfter?.balance_applied).toBe(0);

			const ops = getAdapterOperations(db.adapter);
			expect(await readCustomerBalance(ops, rawCustomerId, Currency.USD)).toBe(
				2_000,
			);
			expect(await readCustomerBalance(ops, rawCustomerId, Currency.KES)).toBe(
				0,
			);
			expect(await checkLedgerConservation(db.adapter)).toEqual([]);
		});

		it("persists per-currency agent policy limits and refuses when a currency has no limit row", async () => {
			const identity = await internalAdapter.createAgentIdentity({
				name: "Procurement Agent",
				external_id: `agent-${randomUUID()}`,
			});
			const policy = await internalAdapter.createAgentAuthorizationPolicy({
				agent_identity_id: identity.id,
				name: "KES policy",
				limits: [{ currency: Currency.KES, max_amount: 50_000 }],
				allowed_providers: ["daraja"],
				required_approvals: 1,
				approval_window_minutes: 60,
			});

			const limits = await internalAdapter.findAgentAuthorizationPolicyLimits(
				policy.id,
			);
			expect(limits).toEqual([{ currency: Currency.KES, max_amount: 50_000 }]);

			const rawPolicyId = stripPrefix(policy.id);
			const ops = getAdapterOperations(db.adapter);
			await ops.remove("agent_authorization_policy_limits", [
				{ field: "policy_id", value: rawPolicyId },
				{ field: "currency", value: Currency.KES },
			]);

			const emptyLimits =
				await internalAdapter.findAgentAuthorizationPolicyLimits(policy.id);
			expect(emptyLimits).toEqual([]);

			let caught: unknown;
			try {
				evaluateAgentAuthorizationPolicy(
					{
						totalAmount: 10_000,
						currency: Currency.KES,
						provider: "daraja",
					},
					{ ...policy, limits: emptyLimits },
				);
			} catch (error) {
				caught = error;
			}
			expect(caught).toBeInstanceOf(ApiError);
			if (!(caught instanceof ApiError)) {
				throw new Error("Expected ApiError");
			}
			expect(caught.errorCode).toBe("AGENT_CURRENCY_NOT_AUTHORIZED");
			expect(Number(caught.statusCode)).toBe(403);
		});
	},
);
