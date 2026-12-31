import { providerPaymentError } from "@senly/errors";
import { MPESA_ERROR_SOURCE } from "@senly/provider/daraja/errors";
import {
	CollectionMethod,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
	RefundStatus,
} from "@senly/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { runWithTransaction } from "@/core/context";
import { stripPrefix } from "@/core/db/utils";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import {
	assertInvariants,
	conservation,
	oneToOneSettlement,
	terminalMonotonicity,
} from "@/core/invariants";
import type {
	LedgerLeg,
	SettlementRow,
	Snapshot,
	StatusTransition,
} from "@/core/invariants/types";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import {
	paymentCapturedPosting,
	refundSettledPosting,
} from "@/core/ledger/postings";
import { resolveRefundTaxPortion } from "@/core/payments/refund-ledger";
import { KES_MPESA, KES_DARAJA } from "@/test-support/ledger-network";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

const AWAITING_ALS_FIX = false;
const concurrencyBlocked = AWAITING_ALS_FIX
	? "blocked on the ALS-polyfill concurrency fix (phase-3 finding)"
	: false;

const withDeadlockGuard = <T>(work: Promise<T>, ms = 15_000): Promise<T> =>
	Promise.race([
		work,
		new Promise<T>((_, reject) =>
			setTimeout(
				() =>
					reject(
						new Error(
							`settlement batch did not settle in ${ms}ms — concurrent deadlock`,
						),
					),
				ms,
			).unref(),
		),
	]);

const AMOUNT = 1500;
const PROVIDER = "daraja";
const PROVIDER_ACCOUNT_ID = "600000";
const SETTLE_FROM = [
	PaymentIntentStatus.REQUIRES_CONFIRMATION,
	PaymentIntentStatus.REQUIRES_ACTION,
	PaymentIntentStatus.PROCESSING,
];

const CONCURRENT_TEST_TIMEOUT = 30_000;

describe.skipIf(skip !== null)("settlement rail-races (real Postgres)", () => {
	let kit: TestDatabase;

	beforeAll(async () => {
		const registry = createTestPaymentRegistry();
		kit = await createTestDatabase(undefined, () => registry);
	}, 120_000);

	afterAll(async () => {
		await kit?.teardown();
	});

	beforeEach(async () => {
		await kit.reset();
	});

	const seed = async () => {
		const customer = await kit.internalAdapter.createCustomer({
			email: `payer-${Date.now()}@example.com`,
			first_name: "Ada",
			last_name: "Lovelace",
			phone_number: "+254700000000",
		});
		const intent = await kit.internalAdapter.createPaymentIntent({
			amount: AMOUNT,
			currency: Currency.KES,
			phone_number: "+254700000000",
			customer_id: customer.id,
			provider: PROVIDER,
		});
		const processing =
			await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{ status: PaymentIntentStatus.PROCESSING },
			);
		expect(processing, "intent should move to PROCESSING").toBeTruthy();

		const invoice = await kit.internalAdapter.createInvoice({
			currency: "KES",
			customer_id: customer.id,
			collection_method: CollectionMethod.SEND_INVOICE,
		});
		await kit.pool.query(
			`update invoices
         set status = 'OPEN', subtotal = $1, total = $1, amount_due = $1,
             finalized_at = now(), updated_at = now(),
             number = 'INV-' || upper(right(replace(id::text, '-', ''), 12))
       where id = $2`,
			[AMOUNT, stripPrefix(invoice.id)],
		);

		return { customer, intent, invoice };
	};

	const settle = async (args: {
		intentId: string;
		invoiceId: string;
		providerEventId: string;
	}): Promise<{ providerEventId: string; transitioned: boolean }> => {
		try {
			return await runWithTransaction(kit.adapter, async () => {
				const providerEvent =
					await kit.internalAdapter.createProviderEventRecord({
						provider: PROVIDER,
						provider_account_id: PROVIDER_ACCOUNT_ID,
						event_id: args.providerEventId,
						event_type: "stk.callback",
						payment_intent_id: args.intentId,
						raw_payload: "{}",
						payload_hash: `hash_${args.providerEventId}`,
						status: "processing",
					});

				const transitioned =
					await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
						args.intentId,
						SETTLE_FROM,
						{
							status: PaymentIntentStatus.SUCCEEDED,
							provider_transaction_id: `MPESA_${args.providerEventId}`,
							completed_at: new Date(),
						},
					);

				if (!transitioned) {
					await kit.internalAdapter.updateProviderEventRecord(
						providerEvent.id,
						{
							status: "ignored",
							processed_at: new Date(),
						},
					);
					return {
						providerEventId: args.providerEventId,
						transitioned: false,
					};
				}

				await postLedgerGroup(
					kit.adapter,
					paymentCapturedPosting({
						...KES_MPESA,
						amount: AMOUNT,
						sourceId: args.intentId,
					}),
				);
				await kit.internalAdapter.payInvoiceIfCurrent(
					args.invoiceId,
					[InvoiceStatus.OPEN],
					{ amount_paid: AMOUNT },
				);
				await kit.internalAdapter.updateProviderEventRecord(providerEvent.id, {
					status: "processed",
					processed_at: new Date(),
				});

				return { providerEventId: args.providerEventId, transitioned: true };
			});
		} catch (error) {
			if (isUniqueConstraintViolation(error)) {
				return { providerEventId: args.providerEventId, transitioned: false };
			}
			throw error;
		}
	};

	const readLedgerLegs = async (): Promise<LedgerLeg[]> => {
		const { rows } = await kit.pool.query<{
			entry_group_id: string;
			account: string;
			direction: "DEBIT" | "CREDIT";
			amount: number;
			currency: string;
			source_type: string;
			source_id: string;
		}>(
			`select entry_group_id, account, direction, amount, currency, source_type, source_id
         from ledger_entries`,
		);
		return rows.map((row) => ({
			entryGroupId: row.entry_group_id,
			account: row.account,
			direction: row.direction,
			amount: row.amount,
			currency: row.currency,
			sourceType: row.source_type,
			sourceId: row.source_id,
		}));
	};

	const distinctLedgerGroupIds = async (): Promise<string[]> => {
		const { rows } = await kit.pool.query<{ entry_group_id: string }>(
			`select distinct entry_group_id from ledger_entries`,
		);
		return rows.map((row) => row.entry_group_id);
	};

	const readSettlements = async (): Promise<SettlementRow[]> => {
		const groupIds = await distinctLedgerGroupIds();
		const { rows } = await kit.pool.query<{
			event_id: string;
			payment_intent_id: string;
			status: string;
		}>(
			`select event_id, payment_intent_id, status from provider_event_records`,
		);
		return rows.map((row) => ({
			providerEventId: row.event_id,
			paymentIntentId: row.payment_intent_id,
			ledgerEntryGroupId:
				row.status === "processed" ? (groupIds[0] ?? null) : null,
		}));
	};

	const readIntentSnapshot = async (intentId: string) => {
		const intent = await kit.internalAdapter.findPaymentIntentById(intentId);
		expect(intent, "intent must exist").toBeTruthy();
		return { id: intent!.id, status: intent!.status, amount: intent!.amount };
	};

	const providerEventCount = async (): Promise<number> => {
		const { rows } = await kit.pool.query<{ count: string }>(
			`select count(*)::text as count from provider_event_records`,
		);
		return Number(rows[0]?.count ?? "0");
	};

	const processedProviderEventCount = async (): Promise<number> => {
		const { rows } = await kit.pool.query<{ count: string }>(
			`select count(*)::text as count from provider_event_records where status = 'processed'`,
		);
		return Number(rows[0]?.count ?? "0");
	};

	it.skipIf(concurrencyBlocked !== false)(
		"collapses N identical rail callbacks to exactly one settlement",
		async () => {
			const { intent, invoice } = await seed();
			const providerEventId = "EVT_DUPLICATE";

			const fire = () =>
				settle({
					intentId: intent.id,
					invoiceId: invoice.id,
					providerEventId,
				});

			const results = await withDeadlockGuard(
				Promise.all([fire(), fire(), fire(), fire(), fire()]),
			);
			const winners = results.filter((r) => r.transitioned);

			expect(winners.length).toBe(1);
			expect(await providerEventCount()).toBe(1);
			expect(await processedProviderEventCount()).toBe(1);
			expect((await distinctLedgerGroupIds()).length).toBe(1);

			const finalIntent = await readIntentSnapshot(intent.id);
			expect(finalIntent.status).toBe(PaymentIntentStatus.SUCCEEDED);

			const finalInvoice = await kit.internalAdapter.findInvoiceById(
				invoice.id,
			);
			expect(finalInvoice?.status).toBe(InvoiceStatus.PAID);
			expect(finalInvoice?.amount_paid).toBe(AMOUNT);

			const snapshot: Snapshot = {
				ledgerLegs: await readLedgerLegs(),
				settlements: await readSettlements(),
				paymentIntents: [finalIntent],
				invoices: [
					{
						id: finalInvoice!.id,
						subtotal: finalInvoice!.subtotal,
						tax: finalInvoice!.tax,
						discount: finalInvoice!.discount,
						total: finalInvoice!.total,
						amountPaid: finalInvoice!.amount_paid,
						amountDue: finalInvoice!.amount_due,
						status: finalInvoice!.status,
					},
				],
			};
			assertInvariants(snapshot);
		},
		CONCURRENT_TEST_TIMEOUT,
	);

	it.skipIf(concurrencyBlocked !== false)(
		"lets one of a live callback and a poll-recovered result settle, never both",
		async () => {
			const { intent, invoice } = await seed();

			const results = await withDeadlockGuard(
				Promise.all([
					settle({
						intentId: intent.id,
						invoiceId: invoice.id,
						providerEventId: "EVT_LIVE_CALLBACK",
					}),
					settle({
						intentId: intent.id,
						invoiceId: invoice.id,
						providerEventId: "EVT_POLL_RECOVERED",
					}),
				]),
			);
			const winners = results.filter((r) => r.transitioned);

			expect(winners.length).toBe(1);
			expect(await providerEventCount()).toBe(2);
			expect(await processedProviderEventCount()).toBe(1);
			expect((await distinctLedgerGroupIds()).length).toBe(1);

			const finalIntent = await readIntentSnapshot(intent.id);
			expect(finalIntent.status).toBe(PaymentIntentStatus.SUCCEEDED);

			const snapshot: Snapshot = {
				ledgerLegs: await readLedgerLegs(),
				settlements: await readSettlements(),
				paymentIntents: [finalIntent],
			};
			assertInvariants(snapshot, [conservation, oneToOneSettlement]);
		},
		CONCURRENT_TEST_TIMEOUT,
	);

	it.skipIf(concurrencyBlocked !== false)(
		"no-ops the CAS loser so a second initiation posts no ledger group",
		async () => {
			const { intent, invoice } = await seed();

			const results = await withDeadlockGuard(
				Promise.all([
					settle({
						intentId: intent.id,
						invoiceId: invoice.id,
						providerEventId: "EVT_INIT_A",
					}),
					settle({
						intentId: intent.id,
						invoiceId: invoice.id,
						providerEventId: "EVT_INIT_B",
					}),
				]),
			);

			const winners = results.filter((r) => r.transitioned);
			const losers = results.filter((r) => !r.transitioned);
			expect(winners.length).toBe(1);
			expect(losers.length).toBe(1);

			expect((await distinctLedgerGroupIds()).length).toBe(1);
			expect(await processedProviderEventCount()).toBe(1);

			const finalIntent = await readIntentSnapshot(intent.id);
			expect(finalIntent.status).toBe(PaymentIntentStatus.SUCCEEDED);

			assertInvariants(
				{
					ledgerLegs: await readLedgerLegs(),
					settlements: await readSettlements(),
				},
				[conservation, oneToOneSettlement],
			);
		},
		CONCURRENT_TEST_TIMEOUT,
	);

	it("keeps a SUCCEEDED intent terminal when a FAILED result arrives after it", async () => {
		const { intent, invoice } = await seed();

		const success = await settle({
			intentId: intent.id,
			invoiceId: invoice.id,
			providerEventId: "EVT_SUCCESS_FIRST",
		});
		expect(success.transitioned).toBe(true);

		const failedTransition =
			await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
				intent.id,
				SETTLE_FROM,
				{
					status: PaymentIntentStatus.FAILED,
					last_error: providerPaymentError(
						"collect",
						"1032",
						new Date(),
						MPESA_ERROR_SOURCE,
					).error,
				},
			);
		expect(failedTransition, "late FAILED CAS must be a no-op").toBeNull();

		const finalIntent = await readIntentSnapshot(intent.id);
		expect(finalIntent.status).toBe(PaymentIntentStatus.SUCCEEDED);

		const transitions: StatusTransition[] = [
			{
				objectType: "payment_intent",
				objectId: intent.id,
				from: PaymentIntentStatus.PROCESSING,
				to: PaymentIntentStatus.SUCCEEDED,
				seq: 0,
			},
		];
		expect((await distinctLedgerGroupIds()).length).toBe(1);
		assertInvariants(
			{
				ledgerLegs: await readLedgerLegs(),
				settlements: await readSettlements(),
				transitions,
			},
			[conservation, oneToOneSettlement, terminalMonotonicity],
		);
	});

	const CAPTURE_GROSS = 11700;
	const CAPTURE_TAX = 1608;

	const seedCapturedIntentWithVat = async () => {
		const customer = await kit.internalAdapter.createCustomer({
			email: `refund-payer-${Date.now()}-${Math.floor(performance.now())}@example.com`,
			first_name: "Ada",
			last_name: "Lovelace",
			phone_number: "+254700000000",
		});
		const intent = await kit.internalAdapter.createPaymentIntent({
			amount: CAPTURE_GROSS,
			currency: Currency.KES,
			phone_number: "+254700000000",
			customer_id: customer.id,
			provider: PROVIDER,
		});
		await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
			intent.id,
			[PaymentIntentStatus.REQUIRES_CONFIRMATION],
			{ status: PaymentIntentStatus.SUCCEEDED, completed_at: new Date() },
		);
		await runWithTransaction(kit.adapter, async () => {
			await postLedgerGroup(
				kit.adapter,
				paymentCapturedPosting({
					...KES_MPESA,
					amount: CAPTURE_GROSS,
					tax: CAPTURE_TAX,
					sourceId: intent.id,
				}),
			);
		});
		return { customer, intent };
	};

	const readVatBalance = async () => {
		const legs = await readLedgerLegs();
		const credits = legs
			.filter((l) => l.account === "VAT_PAYABLE" && l.direction === "CREDIT")
			.reduce((s, l) => s + l.amount, 0);
		const debits = legs
			.filter((l) => l.account === "VAT_PAYABLE" && l.direction === "DEBIT")
			.reduce((s, l) => s + l.amount, 0);
		return { credits, debits, balance: credits - debits, legs };
	};

	it("the schema forbids a second in-flight refund on one intent", async () => {
		const { customer, intent } = await seedCapturedIntentWithVat();

		const first = await kit.internalAdapter.createRefund({
			payment_intent_id: intent.id,
			customer_id: customer.id,
			amount: 5850,
			currency: Currency.KES,
			provider: PROVIDER,
		});
		let rejected = false;
		try {
			await kit.internalAdapter.createRefund({
				payment_intent_id: intent.id,
				customer_id: customer.id,
				amount: 5850,
				currency: Currency.KES,
				provider: PROVIDER,
			});
		} catch (error) {
			// SAFETY: every field is optional and only probed, so a non-pg error just falls through.
			const cause = (
				error as { cause?: { constraint?: string; message?: string } }
			).cause;
			rejected =
				cause?.constraint === "refunds_in_flight_idx" ||
				Boolean(cause?.message?.includes("refunds_in_flight_idx")) ||
				isUniqueConstraintViolation(error);
			if (!rejected) throw error;
		}
		expect(
			rejected,
			"a second in-flight refund on the same intent must violate refunds_in_flight_idx — " +
				"if this fails, concurrent refund settlement became possible and resolveRefundTaxPortion needs a per-intent lock",
		).toBe(true);
		expect(first.status).toBe(RefundStatus.PENDING);
	});

	it("sequential partial refunds drain VAT_PAYABLE to exactly the captured tax", async () => {
		const { customer, intent } = await seedCapturedIntentWithVat();

		const settleOnePartial = async (amount: number) => {
			const created = await kit.internalAdapter.createRefund({
				payment_intent_id: intent.id,
				customer_id: customer.id,
				amount,
				currency: Currency.KES,
				provider: PROVIDER,
			});
			await kit.internalAdapter.updateRefundStatusIfCurrent(
				created.id,
				[RefundStatus.PENDING],
				{ status: RefundStatus.PROCESSING },
			);
			await runWithTransaction(kit.adapter, async () => {
				await kit.internalAdapter.updateRefundStatusIfCurrent(
					created.id,
					[RefundStatus.PROCESSING],
					{ status: RefundStatus.SUCCEEDED, succeeded_at: new Date() },
				);
				const refund = await kit.internalAdapter.findRefundById(created.id);
				expect(refund).toBeTruthy();
				const tax = await resolveRefundTaxPortion(
					refund!,
					kit.internalAdapter,
					kit.adapter,
				);
				await postLedgerGroup(
					kit.adapter,
					refundSettledPosting({
						...KES_DARAJA,
						amount,
						tax,
						sourceId: created.id,
					}),
				);
				const mid = await readVatBalance();
				expect(
					mid.balance,
					"VAT_PAYABLE never negative mid-sequence",
				).toBeGreaterThanOrEqual(0);
			});
		};

		await settleOnePartial(5850);
		await settleOnePartial(5850);

		const { credits, debits, balance, legs } = await readVatBalance();
		expect(credits, "captured VAT credited once").toBe(CAPTURE_TAX);
		expect(
			debits,
			"refunds un-book exactly the captured VAT (drain rule, no over/under)",
		).toBe(CAPTURE_TAX);
		expect(balance, "full refund drains VAT_PAYABLE to zero").toBe(0);
		assertInvariants({ ledgerLegs: legs });
	});
});
