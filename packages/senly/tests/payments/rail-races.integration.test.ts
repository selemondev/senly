/**
 * Rail-race integration tests for the settlement money path against a real
 * PostgreSQL database. These reproduce the worker's settlement mini-sequence
 * (`handlePaymentCallbackDurable`, src/core/queue/workers/worker.ts:389-446)
 * directly inside `runWithTransaction`:
 *
 *   createProviderEventRecord  (compound UNIQUE provider/account/event_id)
 *     -> updatePaymentIntentStatusIfCurrent  (compare-and-set to SUCCEEDED)
 *       -> postLedgerGroup                    (balanced double-entry capture)
 *         -> payInvoiceIfCurrent              (CAS OPEN -> PAID)
 *
 * The whole sequence commits or rolls back atomically, so a duplicate rail
 * event either loses the status CAS (no money moves) or trips the provider-event
 * unique index (the transaction rolls back — still no money moves). We fire the
 * sequence under real concurrency and assert the durable outcome plus the money
 * invariants (I1 conservation, I2 one-to-one settlement, I3 terminal
 * monotonicity) from `@/core/invariants`.
 *
 *   node --import tsx --test src/core/payments/rail-races.integration.test.ts
 *
 * Skips automatically when Docker is unavailable.
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import {
	CollectionMethod,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
	PaymentProviders,
	RefundStatus,
} from "@senly/shared";

import { runWithTransaction } from "@/core/context";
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
import { resolveRefundTaxPortion } from "@/core/queue/workers/worker";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

// The three concurrent rail-race tests below reproduce a CONFIRMED P0 defect: the
// AsyncLocalStorage polyfill in src/core/hooks/polyfill.ts is selected in BOTH Bun and
// Node (because `"AsyncLocalStorage" in globalThis` is false there), and it has no
// async-context isolation — concurrent `runWithTransaction` flows cross transaction
// contexts, orphaning a connection `idle in transaction` (a client-side deadlock) and
// breaking settlement atomicity. See docs/security-hardening/phase-3-concurrency-findings.md.
// These are kept as the permanent regression corpus; flip AWAITING_ALS_FIX to false once
// the one-line fix (use node:async_hooks) is approved and applied — they then PROVE it.
const AWAITING_ALS_FIX = false;
const concurrencyBlocked = AWAITING_ALS_FIX
	? "blocked on the ALS-polyfill concurrency fix (phase-3 finding)"
	: false;

// Hard fail-fast guard so an un-skipped concurrent test can never hang CI: a settlement
// batch that has not resolved in time is the deadlock, surfaced as a failure not a hang.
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
const PROVIDER = PaymentProviders.DARAJA;
const PROVIDER_ACCOUNT_ID = "600000";
// The non-terminal statuses the worker's success CAS accepts. A FAILED result
// arriving late must NOT list SUCCEEDED here — that is the terminal guard.
const SETTLE_FROM = [
	PaymentIntentStatus.REQUIRES_CONFIRMATION,
	PaymentIntentStatus.REQUIRES_ACTION,
	PaymentIntentStatus.PROCESSING,
];

describe(
	"settlement rail-races (real Postgres)",
	{
		skip: skip ?? false,
	},
	() => {
		let kit: TestDatabase;

		before(async () => {
			kit = await createTestDatabase();
		});

		after(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		/** Seed a customer, an OPEN invoice (total = AMOUNT), and a PROCESSING intent. */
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
			assert.ok(processing, "intent should move to PROCESSING");

			const invoice = await kit.internalAdapter.createInvoice({
				customer_id: customer.id,
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
			});
			// Finalize the invoice to OPEN with a real balance the payment will clear.
			await kit.pool.query(
				`update invoices
         set status = 'OPEN', subtotal = $1, total = $1, amount_due = $1,
             finalized_at = now(), updated_at = now()
       where number = $2`,
				[AMOUNT, invoice.number],
			);

			return { customer, intent, invoice };
		};

		/**
		 * One settlement attempt — the worker's success path reproduced verbatim
		 * inside a single transaction. Returns whether this attempt won the CAS.
		 */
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
						// Lost the CAS — the intent was already settled. Record the event as
						// ignored and post no money. This is the reconciliation-vs-live loser.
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

					// Won the CAS — post the balanced capture and clear the invoice, both in
					// this same transaction so the settlement is all-or-nothing.
					await postLedgerGroup(
						kit.adapter,
						paymentCapturedPosting({ amount: AMOUNT, sourceId: args.intentId }),
					);
					await kit.internalAdapter.payInvoiceIfCurrent(args.invoiceId, [
						InvoiceStatus.OPEN,
					]);
					await kit.internalAdapter.updateProviderEventRecord(
						providerEvent.id,
						{
							status: "processed",
							processed_at: new Date(),
						},
					);

					return { providerEventId: args.providerEventId, transitioned: true };
				});
			} catch (error) {
				// A duplicate provider_event_id trips the unique index and rolls the whole
				// transaction back — no partial money state survives.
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

		/**
		 * Project provider_event_records into settlement rows: a `processed` record is
		 * the one that drove the (single) ledger group; every other record settled no
		 * money and carries a null ledger group. If the code ever let two records
		 * settle, both would be `processed` and both would carry a non-null group,
		 * which I2 flags as a double settlement.
		 */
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
			assert.ok(intent, "intent must exist");
			return { id: intent.id, status: intent.status, amount: intent.amount };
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

		it(
			"collapses N identical rail callbacks to exactly one settlement",
			{
				skip: concurrencyBlocked,
			},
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

				// Exactly one attempt persists: the others trip the provider-event unique
				// index and roll back wholesale.
				assert.equal(winners.length, 1);
				assert.equal(await providerEventCount(), 1);
				assert.equal(await processedProviderEventCount(), 1);
				assert.equal((await distinctLedgerGroupIds()).length, 1);

				const finalIntent = await readIntentSnapshot(intent.id);
				assert.equal(finalIntent.status, PaymentIntentStatus.SUCCEEDED);

				const finalInvoice = await kit.internalAdapter.findInvoiceById(
					invoice.id,
				);
				assert.equal(finalInvoice?.status, InvoiceStatus.PAID);
				assert.equal(finalInvoice?.amount_paid, AMOUNT);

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
		);

		it(
			"lets one of a live callback and a poll-recovered result settle, never both",
			{
				skip: concurrencyBlocked,
			},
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

				// Both distinct provider events persist (different unique keys), but the
				// status CAS lets exactly one drive the money.
				assert.equal(winners.length, 1);
				assert.equal(await providerEventCount(), 2);
				assert.equal(await processedProviderEventCount(), 1);
				assert.equal((await distinctLedgerGroupIds()).length, 1);

				const finalIntent = await readIntentSnapshot(intent.id);
				assert.equal(finalIntent.status, PaymentIntentStatus.SUCCEEDED);

				const snapshot: Snapshot = {
					ledgerLegs: await readLedgerLegs(),
					settlements: await readSettlements(),
					paymentIntents: [finalIntent],
				};
				// Reuse the shared invariant predicates directly: no unbalanced group (I1)
				// and no intent settled twice (I2).
				assertInvariants(snapshot, [conservation, oneToOneSettlement]);
			},
		);

		it(
			"no-ops the CAS loser so a second initiation posts no ledger group",
			{
				skip: concurrencyBlocked,
			},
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
				assert.equal(winners.length, 1);
				assert.equal(losers.length, 1);

				// The loser is a genuine no-op: only one ledger group ever exists.
				assert.equal((await distinctLedgerGroupIds()).length, 1);
				assert.equal(await processedProviderEventCount(), 1);

				const finalIntent = await readIntentSnapshot(intent.id);
				assert.equal(finalIntent.status, PaymentIntentStatus.SUCCEEDED);

				assertInvariants(
					{
						ledgerLegs: await readLedgerLegs(),
						settlements: await readSettlements(),
					},
					[conservation, oneToOneSettlement],
				);
			},
		);

		it("keeps a SUCCEEDED intent terminal when a FAILED result arrives after it", async () => {
			const { intent, invoice } = await seed();

			// First settle successfully (records the SUCCEEDED transition).
			const success = await settle({
				intentId: intent.id,
				invoiceId: invoice.id,
				providerEventId: "EVT_SUCCESS_FIRST",
			});
			assert.equal(success.transitioned, true);

			// A late FAILED result: the failure CAS accepts only non-terminal statuses,
			// so it must not match a SUCCEEDED intent.
			const failedTransition =
				await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
					intent.id,
					SETTLE_FROM,
					{
						status: PaymentIntentStatus.FAILED,
						last_error: {
							code: "late_failure",
							message: "provider reported failure after success",
							timestamp: new Date().toISOString(),
						},
					},
				);
			assert.equal(failedTransition, null, "late FAILED CAS must be a no-op");

			const finalIntent = await readIntentSnapshot(intent.id);
			assert.equal(finalIntent.status, PaymentIntentStatus.SUCCEEDED);

			// Only the transitions that actually applied are logged; I3 must hold and no
			// second ledger group appears.
			const transitions: StatusTransition[] = [
				{
					objectType: "payment_intent",
					objectId: intent.id,
					from: PaymentIntentStatus.PROCESSING,
					to: PaymentIntentStatus.SUCCEEDED,
					seq: 0,
				},
			];
			assert.equal((await distinctLedgerGroupIds()).length, 1);
			assertInvariants(
				{
					ledgerLegs: await readLedgerLegs(),
					settlements: await readSettlements(),
					transitions,
				},
				[conservation, oneToOneSettlement, terminalMonotonicity],
			);
		});

		// Shared setup for the refund VAT tests: a SUCCEEDED intent with a
		// VAT-bearing capture posted, plus a helper to reproduce the worker's refund
		// settlement mini-sequence in one transaction.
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

		// Guard test: concurrent partial refunds on one intent are UNREACHABLE because
		// `refunds_in_flight_idx` (UNIQUE(payment_intent_id) WHERE status IN
		// ('PENDING','PROCESSING')) allows only one in-flight refund per intent. This
		// is what makes resolveRefundTaxPortion's read-then-post race-free without a
		// lock. If that index is ever dropped, this test fails loudly.
		it("the schema forbids a second in-flight refund on one intent", async () => {
			const { customer, intent } = await seedCapturedIntentWithVat();

			const first = await kit.internalAdapter.createRefund({
				payment_intent_id: intent.id,
				customer_id: customer.id,
				amount: 5850,
				currency: Currency.KES,
				provider: PROVIDER,
			});
			// `first` is PENDING (in-flight). A second in-flight refund must be rejected.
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
				const cause = (
					error as { cause?: { constraint?: string; message?: string } }
				).cause;
				rejected =
					cause?.constraint === "refunds_in_flight_idx" ||
					Boolean(cause?.message?.includes("refunds_in_flight_idx")) ||
					isUniqueConstraintViolation(error);
				if (!rejected) throw error;
			}
			assert.ok(
				rejected,
				"a second in-flight refund on the same intent must violate refunds_in_flight_idx — " +
					"if this fails, concurrent refund settlement became possible and resolveRefundTaxPortion needs a per-intent lock",
			);
			assert.equal(first.status, RefundStatus.PENDING);
		});

		// Sequential correctness: the normal reachable flow (one refund fully settles,
		// then the next is created) drains VAT_PAYABLE to exactly the captured tax and
		// never negative — the second refund reads the first's committed legs.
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
					assert.ok(refund);
					const tax = await resolveRefundTaxPortion(
						refund,
						kit.internalAdapter,
						kit.adapter,
					);
					await postLedgerGroup(
						kit.adapter,
						refundSettledPosting({ amount, tax, sourceId: created.id }),
					);
					// Never drive VAT negative at any step.
					const mid = await readVatBalance();
					assert.ok(
						mid.balance >= 0,
						"VAT_PAYABLE never negative mid-sequence",
					);
				});
			};

			// Two partials that together consume the whole capture; settle sequentially
			// (the in-flight index guarantees this ordering in production).
			await settleOnePartial(5850);
			await settleOnePartial(5850);

			const { credits, debits, balance, legs } = await readVatBalance();
			assert.equal(credits, CAPTURE_TAX, "captured VAT credited once");
			assert.equal(
				debits,
				CAPTURE_TAX,
				"refunds un-book exactly the captured VAT (drain rule, no over/under)",
			);
			assert.equal(balance, 0, "full refund drains VAT_PAYABLE to zero");
			assertInvariants({ ledgerLegs: legs });
		});
	},
);
