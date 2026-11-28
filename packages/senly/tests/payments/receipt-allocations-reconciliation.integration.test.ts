import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
	Currency,
	PaymentIntentStatus,
	RefundReason,
	RefundStatus,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { runWithClock } from "@/core/context/clock";
import { readCustomerBalance } from "@/core/customer-balance";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import {
	checkLedgerConservation,
	checkReceiptAllocationInvariants,
	reconcileInflows,
} from "@/core/ledger/ledger-reconciliation";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import { paymentCapturedPosting } from "@/core/ledger/postings";
import { settleUnsolicitedAttempt } from "@/core/payments/attempts/attempt-rounds";
import { creditPaymentReceipt } from "@/core/payments/credit-payment-receipt";
import {
	PAYMENT_RECEIPT_CREDIT_REASSIGNED_EVENT,
	reassignPaymentReceiptCredit,
} from "@/core/payments/reassign-credit";
import { sumRefundAmountHeld } from "@/core/payments/refund-reversal-claim";
import {
	assertConfirmedSettleCheck,
	foldSettleChecks,
} from "@/core/payments/settle-check";
import { settleReceipt } from "@/core/payments/settle-receipt";
import {
	bookDuplicateSuccess,
	bookStkDuplicateCharge,
} from "@/core/payments/stk-duplicate-charge";
import { computeRefundableAmount } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { DbPaymentReceipt } from "@/core/types/db/schema/db";
import { KES_MPESA } from "@/test-support/ledger-network";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import type { Database } from "../../../cli/src/commands/database";
import { runChecks } from "../../../cli/src/commands/doctor";

const skip = integrationUnavailableReason();
const DAY_MS = 86_400_000;

const fixedClock = (at: Date) => ({
	now: () => new Date(at.getTime()),
	testClockId: null,
});

const confirmedCheck = (source: string) => {
	const check = foldSettleChecks([{ source, outcome: "confirmed" }]);
	assertConfirmedSettleCheck(check);
	return check;
};

const silentLogger = {
	debug: () => {},
	info: () => {},
	warn: () => {},
	error: () => {},
};

const settleContextFor = (
	kit: TestDatabase,
): Parameters<typeof settleReceipt>[0] => ({
	adapter: kit.adapter,
	internalAdapter: kit.internalAdapter,
	// SAFETY: settleReceipt only reads paymentRegistry/router optionally from context; this test runs without a provider registry.
	options: {} as PaymentContext["options"],
	// SAFETY: silentLogger implements the debug/info/warn/error logger methods settleReceipt and invoice settlement invoke.
	logger: silentLogger as never,
	version: "2026-11-26",
});

const setLedgerCreatedAt = async (
	kit: TestDatabase,
	at: Date,
	whereClause: string,
	params: readonly unknown[],
) => {
	await kit.unguardedQuery(
		["ledger_entries"],
		`update ledger_entries set created_at = $1 where ${whereClause}`,
		[at, ...params],
	);
};

const runDoctorReceiptsCheck = async (
	kit: TestDatabase,
	referenceNow: Date,
) => {
	const dir = await mkdtemp(join(tmpdir(), "senly-doctor-receipts-"));
	const registryModule = resolve(
		import.meta.dirname,
		"../../src/schema-registry/index.ts",
	);
	try {
		await writeFile(
			join(dir, "billing.ts"),
			`import { compileSenlySchemaAtVersion } from ${JSON.stringify(registryModule)};\nexport const billing = { $schema: compileSenlySchemaAtVersion("2026-11-26"), options: { database: {} } };\n`,
		);
		const db: Database = {
			dialect: "postgres",
			query: async (sql, params) => {
				const result = await kit.pool.query(
					sql,
					params ? [...params] : undefined,
				);
				return { rows: result.rows };
			},
			withConnection: async (fn) =>
				fn(async (sql, params) => {
					const result = await kit.pool.query(
						sql,
						params ? [...params] : undefined,
					);
					return { rows: result.rows };
				}),
			close: async () => {},
		};
		const checks = await runChecks({
			cwd: dir,
			config: join(dir, "billing.ts"),
			deps: {
				openDatabase: async () => db,
				now: referenceNow,
			},
		});
		const schemaCheck = checks.find((check) => check.id === "schema");
		expect(schemaCheck?.status).toBe("pass");
		const receiptsCheck = checks.find((check) => check.id === "receipts");
		if (!receiptsCheck) {
			throw new Error("doctor did not return a receipts check");
		}
		return receiptsCheck;
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
};

describe.skipIf(skip !== null)(
	"receipt allocations, reassign_credit, inflow reconciliation, and duplicate success (real Postgres)",
	() => {
		let kit: TestDatabase;

		beforeAll(async () => {
			kit = await createTestDatabase();
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		let customerSeq = 0;
		const createCustomer = (label: string) => {
			customerSeq += 1;
			return kit.internalAdapter.createCustomer({
				email: `${label}-${customerSeq}@example.com`,
				first_name: label,
				phone_number: `+254708374${String(customerSeq).padStart(3, "0")}`,
			});
		};

		const insertReceiptRow = (overrides: {
			transId: string;
			amount: number;
			occurredAt: Date;
			status?: DbPaymentReceipt["status"];
			paymentIntentId?: string | null;
			settledAt?: Date | null;
			settledAmount?: number | null;
			settledCurrency?: Currency | null;
		}) =>
			getAdapterOperations(kit.adapter).create("payment_receipts", {
				provider: "DARAJA",
				provider_transaction_id: overrides.transId,
				payment_reference: overrides.transId,
				amount: overrides.amount,
				currency: Currency.KES,
				provider_transaction_time: "20261123100000",
				provider_recorded_at: overrides.occurredAt,
				receiver_account_id: "174379",
				payer_phone_number: "254708374149",
				normalized_payer_phone_number: "254708374149",
				payer_is_masked: false,
				matched_invoice_id: null,
				payment_intent_id: overrides.paymentIntentId
					? stripPrefix(overrides.paymentIntentId)
					: null,
				transaction_record_id: null,
				raw_payload: {},
				simulated: false,
				status: overrides.status ?? "UNMATCHED",
				status_changes: [],
				network: "mpesa",
				asset_id: "KES",
				asset_amount: String(overrides.amount),
				payer_type: "phone",
				payer_identifier: "254708374149",
				account: "174379",
				occurred_at: overrides.occurredAt,
				settled_at: overrides.settledAt ?? null,
				settled_amount: overrides.settledAmount ?? null,
				settled_currency: overrides.settledCurrency ?? null,
				created_at: overrides.occurredAt,
				updated_at: overrides.settledAt ?? overrides.occurredAt,
			});

		test("settleReceipt writes payment_receipt_allocations and reconciles cleanly beside held, ignored, and dropped receipts", async () => {
			const dayOne = new Date("2026-11-23T10:00:00.000Z");
			const dayEnd = new Date("2026-11-24T00:00:00.000Z");
			const dayStart = new Date("2026-11-23T00:00:00.000Z");

			const customer = await createCustomer("settle-alloc");
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 15_000,
				currency: Currency.KES,
				phone_number: "+254708374149",
				customer_id: customer.id,
				provider: "DARAJA",
			});
			const succeeded =
				await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
					intent.id,
					[PaymentIntentStatus.REQUIRES_CONFIRMATION],
					{
						status: PaymentIntentStatus.SUCCEEDED,
						completed_at: dayOne,
					},
				);
			expect(succeeded).not.toBeNull();
			const receipt = await insertReceiptRow({
				transId: "RCPT-SETTLE-1",
				amount: 15_000,
				occurredAt: dayOne,
				status: "SETTLED",
				paymentIntentId: succeeded!.id,
				settledAt: dayOne,
				settledAmount: 15_000,
				settledCurrency: Currency.KES,
			});
			const attempt = await settleUnsolicitedAttempt(
				{
					adapter: kit.adapter,
					internalAdapter: kit.internalAdapter,
					paymentRegistry: undefined,
				},
				succeeded!,
				"RCPT-SETTLE-1",
				receipt.id,
			);

			await settleReceipt(settleContextFor(kit), {
				check: confirmedCheck("test"),
				paymentIntent: succeeded!,
				captured: true,
				requestId: "req_settle_1",
				receiptId: receipt.id,
				attemptId: attempt?.id ?? null,
			});

			await setLedgerCreatedAt(kit, dayOne, "source_id = $2", [
				stripPrefix(succeeded!.id),
			]);
			await insertReceiptRow({
				transId: "RCPT-HELD-1",
				amount: 2_000,
				occurredAt: dayOne,
				status: "HELD",
			});
			await insertReceiptRow({
				transId: "RCPT-IGNORED-1",
				amount: 3_000,
				occurredAt: dayOne,
				status: "IGNORED",
			});
			await insertReceiptRow({
				transId: "RCPT-DROPPED-1",
				amount: 4_000,
				occurredAt: dayOne,
				status: "DROPPED",
			});

			const allocations = await getAdapterOperations(kit.adapter).findAll(
				"payment_receipt_allocations",
				[{ field: "receipt_id", value: receipt.id }],
			);
			expect(allocations).toHaveLength(1);
			expect(allocations[0]).toMatchObject({
				receipt_id: receipt.id,
				payment_intent_id: stripPrefix(succeeded!.id),
				attempt_id: attempt ? stripPrefix(attempt.id) : null,
				currency: Currency.KES,
			});
			expect(Number(allocations[0]!.amount)).toBe(15_000);

			expect(await checkReceiptAllocationInvariants(kit.adapter)).toEqual([]);

			const rows = await reconcileInflows(kit.adapter, {
				from: dayStart,
				to: dayEnd,
			});
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({
				provider: "DARAJA",
				network: "mpesa",
				assetId: "KES",
				currency: Currency.KES,
				day: "2026-11-23",
				settled: 15_000,
				clearingDebits: 15_000,
				difference: 0,
				receipts: {
					settled: { count: 1, baseUnits: 15_000n },
					ignored: { count: 1, baseUnits: 3_000n },
					dropped: { count: 1, baseUnits: 4_000n },
					suspense: { count: 1, baseUnits: 2_000n, oldestOccurredAt: dayOne },
				},
			});
		});

		test("flags an orphan capture without a receipt and a settled receipt without a capture in reconcileInflows and senly doctor", async () => {
			const dayOne = new Date("2026-11-23T12:00:00.000Z");
			const dayTwo = new Date("2026-11-24T12:00:00.000Z");
			const doctorNow = new Date("2026-11-26T08:00:00.000Z");
			const range = {
				from: new Date("2026-11-23T00:00:00.000Z"),
				to: new Date("2026-11-25T00:00:00.000Z"),
			};

			const orphanCapture = await postLedgerGroup(
				kit.adapter,
				paymentCapturedPosting({
					...KES_MPESA,
					amount: 12_000,
					sourceId: "00000000-0000-7000-8000-000000000101",
				}),
			);
			await setLedgerCreatedAt(kit, dayOne, "entry_group_id = $2", [
				orphanCapture[0]!.entry_group_id,
			]);

			const uncapturedReceipt = await insertReceiptRow({
				transId: "RCPT-NO-CAPTURE",
				amount: 9_000,
				occurredAt: dayTwo,
				status: "SETTLED",
				settledAt: dayTwo,
				settledAmount: 9_000,
				settledCurrency: Currency.KES,
			});

			const rows = await reconcileInflows(kit.adapter, range);
			const orphanRow = rows.find((row) => row.day === "2026-11-23");
			const uncapturedRow = rows.find((row) => row.day === "2026-11-24");
			expect(orphanRow).toMatchObject({
				settled: 0,
				clearingDebits: 12_000,
				difference: -12_000,
			});
			expect(orphanRow?.entryIds.length).toBeGreaterThan(0);
			expect(uncapturedRow).toMatchObject({
				settled: 9_000,
				clearingDebits: 0,
				difference: 9_000,
				receiptIds: [uncapturedReceipt.id],
			});

			const doctorCheck = await runDoctorReceiptsCheck(kit, doctorNow);
			expect(doctorCheck.status).toBe("fail");
			expect(doctorCheck.findings).toHaveLength(2);
			expect(
				doctorCheck.findings?.every((f) => f.code === "inflow_difference"),
			).toBe(true);
		});

		test("after reassign_credit on a later day, reconcileInflows reports zero inflow_difference on both days and senly doctor passes", async () => {
			const settleDay = new Date("2026-11-22T10:00:00.000Z");
			const reassignDay = new Date("2026-11-24T14:00:00.000Z");
			const doctorNow = new Date("2026-11-26T08:00:00.000Z");

			const customerA = await createCustomer("wrong-customer");
			const customerB = await createCustomer("right-customer");
			const receiptRow = await insertReceiptRow({
				transId: "RCPT-REASSIGN-1",
				amount: 18_000,
				occurredAt: settleDay,
				status: "UNMATCHED",
			});

			const credited = await runWithClock(fixedClock(settleDay), () =>
				creditPaymentReceipt(
					kit.internalAdapter,
					kit.adapter,
					{
						receiptId: addPrefix("payment_receipts", receiptRow.id),
						customerId: customerA.id,
					},
					{ apiVersion: "2026-11-26", requestId: "req_credit_1" },
				),
			);

			await kit.pool.query(
				`update payment_receipts set settled_at = $1 where id = $2`,
				[settleDay, receiptRow.id],
			);
			await setLedgerCreatedAt(kit, settleDay, "source_id = $2", [
				stripPrefix(credited.paymentIntent.id),
			]);

			const reassigned = await runWithClock(fixedClock(reassignDay), () =>
				reassignPaymentReceiptCredit(
					kit.internalAdapter,
					kit.adapter,
					{
						receiptId: addPrefix("payment_receipts", receiptRow.id),
						customerId: customerB.id,
						actor: "ops@senly.dev",
						note: "Credited wrong customer account reference",
					},
					{ apiVersion: "2026-11-26", requestId: "req_reassign_1" },
				),
			);

			await setLedgerCreatedAt(kit, reassignDay, "source_id in ($2, $3)", [
				stripPrefix(reassigned.correctionRefund.id),
				stripPrefix(reassigned.paymentIntent.id),
			]);

			const ops = getAdapterOperations(kit.adapter);
			expect(
				await readCustomerBalance(ops, stripPrefix(customerA.id), Currency.KES),
			).toBe(0);
			expect(
				await readCustomerBalance(ops, stripPrefix(customerB.id), Currency.KES),
			).toBe(18_000);

			const storedReceipt = await ops.findOne("payment_receipts", [
				{ field: "id", value: receiptRow.id },
			]);
			expect(storedReceipt?.status).toBe("SETTLED");
			expect(Number(storedReceipt?.settled_amount)).toBe(18_000);
			expect(storedReceipt?.settled_currency).toBe(Currency.KES);
			expect(storedReceipt?.settled_at?.toISOString()).toBe(
				settleDay.toISOString(),
			);

			const allocations = await ops.findAll("payment_receipt_allocations", [
				{ field: "receipt_id", value: receiptRow.id },
			]);
			expect(allocations).toHaveLength(2);
			expect(allocations.map((row) => row.payment_intent_id).sort()).toEqual(
				[
					stripPrefix(credited.paymentIntent.id),
					stripPrefix(reassigned.paymentIntent.id),
				].sort(),
			);

			const refundRow = await ops.findOne("refunds", [
				{ field: "id", value: stripPrefix(reassigned.correctionRefund.id) },
			]);
			expect(refundRow?.status).toBe(RefundStatus.SUCCEEDED);
			expect(refundRow?.reason).toBe(RefundReason.RESOLUTION_CORRECTION);
			expect(refundRow?.from_balance).toBe(true);
			expect(
				reassigned.events.some(
					(event) => event.type === PAYMENT_RECEIPT_CREDIT_REASSIGNED_EVENT,
				),
			).toBe(true);

			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
			expect(await checkReceiptAllocationInvariants(kit.adapter)).toEqual([]);

			const from = new Date(Date.UTC(2026, 10, 26) - 7 * DAY_MS);
			const to = new Date(Date.UTC(2026, 10, 26));
			const rows = await reconcileInflows(kit.adapter, { from, to });
			expect(
				rows.map((row) => ({
					day: row.day,
					settled: row.settled,
					clearingDebits: row.clearingDebits,
					difference: row.difference,
				})),
			).toEqual([
				{
					day: "2026-11-22",
					settled: 18_000,
					clearingDebits: 18_000,
					difference: 0,
				},
				{
					day: "2026-11-24",
					settled: 0,
					clearingDebits: 0,
					difference: 0,
				},
			]);

			const doctorCheck = await runDoctorReceiptsCheck(kit, doctorNow);
			expect(doctorCheck.status).toBe("pass");
			expect(doctorCheck.findings ?? []).toEqual([]);

			const replayed = await runWithClock(fixedClock(reassignDay), () =>
				reassignPaymentReceiptCredit(
					kit.internalAdapter,
					kit.adapter,
					{
						receiptId: addPrefix("payment_receipts", receiptRow.id),
						customerId: customerB.id,
						actor: "ops@senly.dev",
						note: "Retry same reassignment key",
						idempotencyKey: "reassign-k1",
					},
					{ apiVersion: "2026-11-26", requestId: "req_reassign_k1_first" },
				),
			).catch(() => null);
			expect(replayed).toBeNull();
		});

		test("reassignPaymentReceiptCredit replays idempotently on same key even after a subsequent reassignment A -> B -> C", async () => {
			const settleDay = new Date("2026-11-22T10:00:00.000Z");
			const reassignOneDay = new Date("2026-11-23T11:00:00.000Z");
			const reassignTwoDay = new Date("2026-11-24T12:00:00.000Z");

			const customerA = await createCustomer("chain-a");
			const customerB = await createCustomer("chain-b");
			const customerC = await createCustomer("chain-c");
			const receiptRow = await insertReceiptRow({
				transId: "RCPT-REASSIGN-CHAIN",
				amount: 14_000,
				occurredAt: settleDay,
				status: "UNMATCHED",
			});
			const publicReceiptId = addPrefix("payment_receipts", receiptRow.id);

			await runWithClock(fixedClock(settleDay), () =>
				creditPaymentReceipt(
					kit.internalAdapter,
					kit.adapter,
					{ receiptId: publicReceiptId, customerId: customerA.id },
					{ apiVersion: "2026-11-26", requestId: "req_chain_credit" },
				),
			);

			const first = await runWithClock(fixedClock(reassignOneDay), () =>
				reassignPaymentReceiptCredit(
					kit.internalAdapter,
					kit.adapter,
					{
						receiptId: publicReceiptId,
						customerId: customerB.id,
						actor: "ops@senly.dev",
						note: "Move A to B",
						idempotencyKey: "k1",
					},
					{ apiVersion: "2026-11-26", requestId: "req_chain_ab" },
				),
			);
			expect(first.created).toBe(true);

			const immediateRetry = await runWithClock(
				fixedClock(reassignOneDay),
				() =>
					reassignPaymentReceiptCredit(
						kit.internalAdapter,
						kit.adapter,
						{
							receiptId: publicReceiptId,
							customerId: customerB.id,
							actor: "ops@senly.dev",
							note: "Move A to B",
							idempotencyKey: "k1",
						},
						{ apiVersion: "2026-11-26", requestId: "req_chain_ab_retry" },
					),
			);
			expect(immediateRetry.created).toBe(false);
			expect(immediateRetry.paymentIntent.id).toBe(first.paymentIntent.id);
			expect(immediateRetry.correctionRefund.id).toBe(
				first.correctionRefund.id,
			);

			const second = await runWithClock(fixedClock(reassignTwoDay), () =>
				reassignPaymentReceiptCredit(
					kit.internalAdapter,
					kit.adapter,
					{
						receiptId: publicReceiptId,
						customerId: customerC.id,
						actor: "ops@senly.dev",
						note: "Move B to C",
						idempotencyKey: "k2",
					},
					{ apiVersion: "2026-11-26", requestId: "req_chain_bc" },
				),
			);
			expect(second.created).toBe(true);
			expect(second.paymentIntent.id).not.toBe(first.paymentIntent.id);

			const replayK1AfterC = await runWithClock(
				fixedClock(reassignTwoDay),
				() =>
					reassignPaymentReceiptCredit(
						kit.internalAdapter,
						kit.adapter,
						{
							receiptId: publicReceiptId,
							customerId: customerB.id,
							actor: "ops@senly.dev",
							note: "Move A to B",
							idempotencyKey: "k1",
						},
						{ apiVersion: "2026-11-26", requestId: "req_chain_ab_late_retry" },
					),
			);
			expect(replayK1AfterC.created).toBe(false);
			expect(replayK1AfterC.paymentIntent.id).toBe(first.paymentIntent.id);
			expect(replayK1AfterC.correctionRefund.id).toBe(
				first.correctionRefund.id,
			);
			expect(replayK1AfterC.allocation.payment_intent_id).toBe(
				stripPrefix(first.paymentIntent.id),
			);

			const ops = getAdapterOperations(kit.adapter);
			expect(
				await readCustomerBalance(ops, stripPrefix(customerA.id), Currency.KES),
			).toBe(0);
			expect(
				await readCustomerBalance(ops, stripPrefix(customerB.id), Currency.KES),
			).toBe(0);
			expect(
				await readCustomerBalance(ops, stripPrefix(customerC.id), Currency.KES),
			).toBe(14_000);
			expect(await checkReceiptAllocationInvariants(kit.adapter)).toEqual([]);
		});

		test("bookStkDuplicateCharge with no pre-existing C2B receipt creates a settled receipt and allocation, passes I20/I27/I28, and has zero inflow_difference", async () => {
			const paidAt = new Date("2026-11-23T09:00:00.000Z");
			const dupAt = new Date("2026-11-23T09:05:00.000Z");
			const customer = await createCustomer("stk-dup-live");

			const realIntent = await kit.internalAdapter.createPaymentIntent({
				amount: 10_000,
				currency: Currency.KES,
				phone_number: "+254708374149",
				customer_id: customer.id,
				provider: "DARAJA",
			});
			const paidIntent =
				await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
					realIntent.id,
					[PaymentIntentStatus.REQUIRES_CONFIRMATION],
					{
						status: PaymentIntentStatus.SUCCEEDED,
						completed_at: paidAt,
					},
				);
			await kit.internalAdapter.createPaymentAttempt({
				payment_intent_id: paidIntent!.id,
				provider: "DARAJA",
				network: "mpesa",
				flow: "PUSH_PROMPT",
				status: "SUPERSEDED",
				amount: 10_000,
				currency: Currency.KES,
				asset_id: "KES",
				asset_symbol: "KES",
				asset_decimals: 2,
				asset_unit: "KES",
				asset_amount: 10_000n,
				asset_offset: 0n,
				asset_amount_received: 0n,
				provider_reference: "ws_CO_DUP_2",
				payer_type: "phone",
				payer_identifier: "+254708374149",
				account: "174379",
				raw: {},
			});
			const realReceipt = await insertReceiptRow({
				transId: "RCPT-STK-REAL-1",
				amount: 10_000,
				occurredAt: paidAt,
				status: "SETTLED",
				paymentIntentId: paidIntent!.id,
				settledAt: paidAt,
				settledAmount: 10_000,
				settledCurrency: Currency.KES,
			});
			const realAttempt = await settleUnsolicitedAttempt(
				{
					adapter: kit.adapter,
					internalAdapter: kit.internalAdapter,
					paymentRegistry: undefined,
				},
				paidIntent!,
				"ws_CO_REAL_1",
				realReceipt.id,
				{ providerMetadata: { provider_receipt_number: "RCPT-STK-REAL-1" } },
			);
			await settleReceipt(settleContextFor(kit), {
				check: confirmedCheck("test"),
				paymentIntent: paidIntent!,
				captured: true,
				requestId: "req_stk_real",
				receiptId: realReceipt.id,
				attemptId: realAttempt?.id ?? null,
			});

			const booked = await runWithClock(fixedClock(dupAt), () =>
				bookStkDuplicateCharge(
					{ adapter: kit.adapter, internalAdapter: kit.internalAdapter },
					{
						paymentIntentId: paidIntent!.id,
						checkoutRequestId: "ws_CO_DUP_2",
						receiptNumber: "RCPT-STK-DUP-LIVE-1",
						amount: 10_000,
						receipt: null,
					},
					{ apiVersion: "2026-11-26", requestId: "req_stk_dup_live" },
				),
			);
			expect(booked).not.toBeNull();

			const ops = getAdapterOperations(kit.adapter);
			const dupReceipt = await ops.findOne("payment_receipts", [
				{ field: "provider_transaction_id", value: "RCPT-STK-DUP-LIVE-1" },
			]);
			expect(dupReceipt).not.toBeNull();
			expect(dupReceipt?.status).toBe("SETTLED");
			expect(Number(dupReceipt?.settled_amount)).toBe(10_000);
			expect(dupReceipt?.settled_currency).toBe(Currency.KES);

			const dupAllocations = await ops.findAll("payment_receipt_allocations", [
				{ field: "receipt_id", value: dupReceipt!.id },
			]);
			expect(dupAllocations).toHaveLength(1);
			expect(dupAllocations[0]?.payment_intent_id).toBe(
				stripPrefix(booked!.paymentIntent.id),
			);

			await kit.pool.query(
				`update payment_receipts set settled_at = $1 where id in ($2, $3)`,
				[dupAt, realReceipt.id, dupReceipt!.id],
			);
			await setLedgerCreatedAt(kit, dupAt, "source_id in ($2, $3)", [
				stripPrefix(paidIntent!.id),
				stripPrefix(booked!.paymentIntent.id),
			]);

			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
			expect(await checkReceiptAllocationInvariants(kit.adapter)).toEqual([]);
			const rows = await reconcileInflows(kit.adapter, {
				from: new Date("2026-11-23T00:00:00.000Z"),
				to: new Date("2026-11-24T00:00:00.000Z"),
			});
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({
				settled: 20_000,
				clearingDebits: 20_000,
				difference: 0,
			});
		});

		test("bookDuplicateSuccess refuses cross-currency receipts with CURRENCY_MISMATCH and refuses already-claimed receipts without double allocation", async () => {
			const at = new Date("2026-11-23T10:00:00.000Z");
			const customer = await createCustomer("dup-guard");
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 5_000,
				currency: Currency.KES,
				phone_number: "+254708374149",
				customer_id: customer.id,
				provider: "DARAJA",
			});
			const paidIntent =
				await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
					intent.id,
					[PaymentIntentStatus.REQUIRES_CONFIRMATION],
					{
						status: PaymentIntentStatus.SUCCEEDED,
						completed_at: at,
					},
				);

			const ops = getAdapterOperations(kit.adapter);
			const usdReceiptRow = await ops.create("payment_receipts", {
				provider: "DARAJA",
				provider_transaction_id: "RCPT-GUARD-USD",
				payment_reference: "RCPT-GUARD-USD",
				amount: 5_000,
				currency: Currency.USD,
				provider_transaction_time: "20261123100000",
				provider_recorded_at: at,
				receiver_account_id: "174379",
				payer_phone_number: "254708374149",
				normalized_payer_phone_number: "254708374149",
				payer_is_masked: false,
				matched_invoice_id: null,
				payment_intent_id: null,
				transaction_record_id: null,
				raw_payload: {},
				simulated: false,
				status: "UNMATCHED",
				status_changes: [],
				network: "mpesa",
				asset_id: Currency.USD,
				asset_amount: "5000",
				payer_type: "phone",
				payer_identifier: "254708374149",
				account: "174379",
				occurred_at: at,
				settled_at: null,
				settled_amount: null,
				settled_currency: null,
				created_at: at,
				updated_at: at,
			});
			const usdReceipt =
				await kit.internalAdapter.findPaymentReceiptByProviderTransactionId(
					"DARAJA",
					"RCPT-GUARD-USD",
				);
			await expect(
				bookDuplicateSuccess(
					{ adapter: kit.adapter, internalAdapter: kit.internalAdapter },
					{
						paymentIntentId: paidIntent!.id,
						receipt: usdReceipt!,
						autoRefund: false,
					},
					{ apiVersion: "2026-11-26", requestId: "req_dup_usd" },
				),
			).rejects.toMatchObject({ errorCode: "CURRENCY_MISMATCH" });
			expect(
				await ops.findAll("payment_receipt_allocations", [
					{ field: "receipt_id", value: usdReceiptRow.id },
				]),
			).toEqual([]);

			const kesReceiptRow = await insertReceiptRow({
				transId: "RCPT-GUARD-KES",
				amount: 5_000,
				occurredAt: at,
				status: "UNMATCHED",
			});
			const kesReceipt =
				await kit.internalAdapter.findPaymentReceiptByProviderTransactionId(
					"DARAJA",
					"RCPT-GUARD-KES",
				);
			const [firstResult, secondResult] = await Promise.all([
				bookDuplicateSuccess(
					{ adapter: kit.adapter, internalAdapter: kit.internalAdapter },
					{
						paymentIntentId: paidIntent!.id,
						receipt: kesReceipt!,
						autoRefund: false,
					},
					{ apiVersion: "2026-11-26", requestId: "req_dup_race_1" },
				),
				bookDuplicateSuccess(
					{ adapter: kit.adapter, internalAdapter: kit.internalAdapter },
					{
						paymentIntentId: paidIntent!.id,
						receipt: kesReceipt!,
						autoRefund: false,
					},
					{ apiVersion: "2026-11-26", requestId: "req_dup_race_2" },
				),
			]);
			const winners = [firstResult, secondResult].filter(Boolean);
			expect(winners).toHaveLength(1);
			expect(
				await ops.findAll("payment_receipt_allocations", [
					{ field: "receipt_id", value: kesReceiptRow.id },
				]),
			).toHaveLength(1);
			expect(
				await readCustomerBalance(ops, stripPrefix(customer.id), Currency.KES),
			).toBe(5_000);
		});

		test("duplicate success on a paid intent creates a balance-funding intent for its receipt with its own posting and allocation and leaves the real capture refundable amount unchanged", async () => {
			const paidAt = new Date("2026-11-23T09:00:00.000Z");
			const dupAt = new Date("2026-11-23T09:05:00.000Z");
			const customer = await createCustomer("dup-success");

			const realIntent = await kit.internalAdapter.createPaymentIntent({
				amount: 20_000,
				currency: Currency.KES,
				phone_number: "+254708374149",
				customer_id: customer.id,
				provider: "DARAJA",
			});
			const paidIntent =
				await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
					realIntent.id,
					[PaymentIntentStatus.REQUIRES_CONFIRMATION],
					{
						status: PaymentIntentStatus.SUCCEEDED,
						completed_at: paidAt,
					},
				);
			const realReceipt = await insertReceiptRow({
				transId: "RCPT-REAL-1",
				amount: 20_000,
				occurredAt: paidAt,
				status: "SETTLED",
				paymentIntentId: paidIntent!.id,
				settledAt: paidAt,
				settledAmount: 20_000,
				settledCurrency: Currency.KES,
			});
			const realAttempt = await settleUnsolicitedAttempt(
				{
					adapter: kit.adapter,
					internalAdapter: kit.internalAdapter,
					paymentRegistry: undefined,
				},
				paidIntent!,
				"RCPT-REAL-1",
				realReceipt.id,
			);
			await settleReceipt(settleContextFor(kit), {
				check: confirmedCheck("test"),
				paymentIntent: paidIntent!,
				captured: true,
				requestId: "req_real_capture",
				receiptId: realReceipt.id,
				attemptId: realAttempt?.id ?? null,
			});

			const dupReceiptRow = await insertReceiptRow({
				transId: "RCPT-DUP-1",
				amount: 20_000,
				occurredAt: dupAt,
				status: "UNMATCHED",
			});
			const dupReceipt =
				await kit.internalAdapter.findPaymentReceiptByProviderTransactionId(
					"DARAJA",
					"RCPT-DUP-1",
				);
			expect(dupReceipt).not.toBeNull();

			const booking = await runWithClock(fixedClock(dupAt), () =>
				bookDuplicateSuccess(
					{ adapter: kit.adapter, internalAdapter: kit.internalAdapter },
					{
						paymentIntentId: paidIntent!.id,
						receipt: dupReceipt!,
						autoRefund: true,
					},
					{ apiVersion: "2026-11-26", requestId: "req_dup_1" },
				),
			);
			expect(booking).not.toBeNull();
			expect(booking!.paymentIntent.id).not.toBe(paidIntent!.id);
			expect(booking!.paymentIntent.metadata).toMatchObject({
				kind: "balance_funding",
				duplicate_of: paidIntent!.id,
			});
			expect(booking!.refund?.refund.payment_intent_id).toBe(
				booking!.paymentIntent.id,
			);
			expect(booking!.refund?.refund.from_balance).toBe(true);
			expect(booking!.refund?.refund.idempotency_key).toBe(
				"auto_refund_RCPT-DUP-1",
			);

			const ops = getAdapterOperations(kit.adapter);
			const dupLedger = await ops.findAll("ledger_entries", [
				{ field: "source_type", value: "payment_intent" },
				{ field: "source_id", value: stripPrefix(booking!.paymentIntent.id) },
			]);
			expect(
				dupLedger.map((entry) => ({
					account: entry.account,
					direction: entry.direction,
					amount: Number(entry.amount),
				})),
			).toEqual(
				expect.arrayContaining([
					{ account: "PROVIDER_CLEARING", direction: "DEBIT", amount: 20_000 },
					{ account: "CUSTOMER_BALANCE", direction: "CREDIT", amount: 20_000 },
				]),
			);

			const dupAllocations = await ops.findAll("payment_receipt_allocations", [
				{ field: "receipt_id", value: dupReceiptRow.id },
			]);
			expect(dupAllocations).toHaveLength(1);
			expect(dupAllocations[0]).toMatchObject({
				receipt_id: dupReceiptRow.id,
				payment_intent_id: stripPrefix(booking!.paymentIntent.id),
				currency: Currency.KES,
			});
			expect(Number(dupAllocations[0]!.amount)).toBe(20_000);

			const realRefundable = computeRefundableAmount(
				paidIntent!.amount,
				await sumRefundAmountHeld(kit.internalAdapter, paidIntent!.id),
			);
			expect(realRefundable).toBe(20_000);
			expect(
				await kit.internalAdapter.findRefundsByPaymentIntent(paidIntent!.id),
			).toEqual([]);

			await kit.pool.query(
				`update payment_receipts set settled_at = $1 where id in ($2, $3)`,
				[dupAt, realReceipt.id, dupReceiptRow.id],
			);
			await setLedgerCreatedAt(kit, dupAt, "source_id in ($2, $3)", [
				stripPrefix(paidIntent!.id),
				stripPrefix(booking!.paymentIntent.id),
			]);

			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
			expect(await checkReceiptAllocationInvariants(kit.adapter)).toEqual([]);
			const rows = await reconcileInflows(kit.adapter, {
				from: new Date("2026-11-23T00:00:00.000Z"),
				to: new Date("2026-11-24T00:00:00.000Z"),
			});
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({
				settled: 40_000,
				clearingDebits: 40_000,
				difference: 0,
			});
		});
	},
);
