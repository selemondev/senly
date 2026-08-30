/**
 * Integration coverage for the arrears email-link collection feature against a
 * real PostgreSQL database (the same `drizzleAdapter` -> `createInternalAdapter`
 * path the app uses). Money is KES MINOR units (integers). All timestamps on the
 * raw DB rows are `Date`s; on `InvoiceResponse` `due_date` is unix SECONDS.
 *
 * These tests double as regression guards for the four code-review fixes
 * (see HANDOFF.md "CODE-REVIEW FIXES"):
 *   #1 double-charge DB guard (partial unique `payment_intent_open_invoice_idx`)
 *   #2 re-anchor stale due_date at finalize (never born-overdue)
 *   #3 findInvoicesForDunning ordering + DB limit (no earliest-due starvation)
 *
 *   node --import tsx --test src/core/payments/arrears-collection.integration.test.ts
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
} from "@senly/shared";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import { handleInvoiceDunningSweep } from "@/core/queue/workers/worker";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const NON_TERMINAL_PI_STATUSES = [
	PaymentIntentStatus.REQUIRES_CONFIRMATION,
	PaymentIntentStatus.PROCESSING,
	PaymentIntentStatus.REQUIRES_ACTION,
];

describe("arrears email-link collection (real Postgres)", {
	skip: skip ?? false,
}, () => {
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

	// --- seed helpers ---------------------------------------------------------

	let emailSeq = 0;
	const seedCustomer = async () => {
		emailSeq += 1;
		return kit.internalAdapter.createCustomer({
			email: `arrears-${Date.now()}-${emailSeq}@example.com`,
			first_name: "Ada",
			last_name: "Lovelace",
			phone_number: "+254700000000",
		});
	};

	/** Raw invoice row read straight from Postgres, keyed by invoice number. */
	const rawInvoice = async (number: string) => {
		const { rows } = await kit.pool.query<{
			status: string;
			collection_method: string;
			payment_token: string | null;
			due_date: Date | null;
			created_at: Date;
			attempt_count: number;
			next_payment_attempt: Date | null;
			amount_paid: number;
			amount_due: number;
			total: number;
		}>(`select * from invoices where number = $1`, [number]);
		return rows[0];
	};

	/** Give an invoice a real balance so settlement has something to clear. */
	const setBalance = async (number: string, amount: number) => {
		await kit.pool.query(
			`update invoices set subtotal = $1, total = $1, amount_due = $1 where number = $2`,
			[amount, number],
		);
	};

	// --- 1. Finalize stamps due_date + payment_token (SEND_INVOICE only) ------

	it("stamps payment_token + due_date on finalize for SEND_INVOICE and neither for CHARGE_AUTOMATICALLY", async () => {
		const customer = await seedCustomer();

		const sendInvoice = await kit.internalAdapter.createInvoice({
			customer_id: customer.id,
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 5,
		});
		const finalizedSend = await kit.internalAdapter.finalizeInvoice(
			sendInvoice.id,
		);
		assert.ok(finalizedSend, "SEND_INVOICE finalize should return the invoice");
		assert.equal(finalizedSend.status, InvoiceStatus.OPEN);
		assert.notEqual(finalizedSend.due_date, null, "due_date must be set");

		const sendRow = await rawInvoice(sendInvoice.number);
		assert.ok(sendRow);
		assert.ok(
			sendRow.payment_token,
			"SEND_INVOICE must mint a payment_token at finalize",
		);
		assert.notEqual(sendRow.due_date, null);

		const autoInvoice = await kit.internalAdapter.createInvoice({
			customer_id: customer.id,
			collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
			days_until_due: 5,
		});
		const finalizedAuto = await kit.internalAdapter.finalizeInvoice(
			autoInvoice.id,
		);
		assert.ok(finalizedAuto);
		assert.equal(finalizedAuto.status, InvoiceStatus.OPEN);

		const autoRow = await rawInvoice(autoInvoice.number);
		assert.ok(autoRow);
		assert.equal(
			autoRow.payment_token,
			null,
			"CHARGE_AUTOMATICALLY must NOT mint a payment_token",
		);
		assert.equal(
			autoRow.due_date,
			null,
			"CHARGE_AUTOMATICALLY takes no SEND_INVOICE due_date stamping",
		);
	});

	// --- 2. Fix #2 — re-anchor stale due_date at finalize ---------------------

	it("re-anchors a stale due_date to the future at finalize (never born-overdue)", async () => {
		const customer = await seedCustomer();
		const invoice = await kit.internalAdapter.createInvoice({
			customer_id: customer.id,
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 7,
		});

		// Backdate so the create-time due_date is already in the past: the invoice
		// lingered 30d in DRAFT and its stamped due_date (created + 7d) is 23d ago.
		await kit.pool.query(
			`update invoices
           set created_at = now() - interval '30 days',
               due_date   = now() - interval '23 days'
         where number = $1`,
			[invoice.number],
		);

		const before = Date.now();
		const finalized = await kit.internalAdapter.finalizeInvoice(invoice.id);
		const afterFinalize = Date.now();
		assert.ok(finalized);

		const row = await rawInvoice(invoice.number);
		assert.ok(row);
		assert.ok(row.due_date, "due_date must still be set");
		assert.ok(
			row.due_date.getTime() > afterFinalize,
			`re-anchored due_date (${row.due_date.toISOString()}) must be in the FUTURE, not born-overdue`,
		);
		// Interval preserved: original was 7d (created+7d), so ~finalizedAt + 7d.
		const expected = before + 7 * MS_PER_DAY;
		assert.ok(
			Math.abs(row.due_date.getTime() - expected) < 5 * 60 * 1000,
			"re-anchor should preserve the caller's 7-day interval from finalize",
		);
	});

	it("leaves an already-future due_date UNCHANGED at finalize", async () => {
		const customer = await seedCustomer();
		const invoice = await kit.internalAdapter.createInvoice({
			customer_id: customer.id,
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 7,
		});

		const beforeRow = await rawInvoice(invoice.number);
		assert.ok(beforeRow);
		assert.ok(beforeRow.due_date && beforeRow.due_date.getTime() > Date.now());

		await kit.internalAdapter.finalizeInvoice(invoice.id);

		const afterRow = await rawInvoice(invoice.number);
		assert.ok(afterRow);
		assert.equal(
			afterRow.due_date?.getTime(),
			beforeRow.due_date?.getTime(),
			"a future due_date (subscriptions / prompt finalize) must not move",
		);
	});

	// --- 3. Token round-trip --------------------------------------------------

	it("round-trips the minted payment token both directions and rejects a bogus one", async () => {
		const customer = await seedCustomer();
		const invoice = await kit.internalAdapter.createInvoice({
			customer_id: customer.id,
			collection_method: CollectionMethod.SEND_INVOICE,
		});
		await kit.internalAdapter.finalizeInvoice(invoice.id);

		const token = await kit.internalAdapter.findInvoicePaymentToken(invoice.id);
		assert.ok(token, "finalize must have minted a token");

		const byToken = await kit.internalAdapter.findInvoiceByPaymentToken(token);
		assert.ok(byToken, "token must resolve back to an invoice");
		assert.equal(byToken.id, invoice.id);
		assert.equal(byToken.number, invoice.number);

		const bogus =
			await kit.internalAdapter.findInvoiceByPaymentToken("pay_does_not_exist");
		assert.equal(bogus, null, "an unknown token must resolve to null");
	});

	// --- 4. Settlement to PAID (models the Daraja callback) -------------------

	it("settles a finalized SEND_INVOICE invoice to PAID via payInvoiceIfCurrent", async () => {
		const AMOUNT = 250_000; // KES 2,500.00 in minor units
		const customer = await seedCustomer();
		const invoice = await kit.internalAdapter.createInvoice({
			customer_id: customer.id,
			collection_method: CollectionMethod.SEND_INVOICE,
		});
		await setBalance(invoice.number, AMOUNT);
		const finalized = await kit.internalAdapter.finalizeInvoice(invoice.id);
		assert.ok(finalized);
		assert.equal(finalized.status, InvoiceStatus.OPEN);
		assert.equal(finalized.amount_due, AMOUNT);

		// Model the hosted /pay page creating a linked intent for exactly the due.
		const intent = await kit.internalAdapter.createPaymentIntent({
			amount: finalized.amount_due,
			currency: Currency.KES,
			phone_number: "+254700000000",
			customer_id: customer.id,
			provider: PaymentProviders.DARAJA,
			invoice_id: invoice.id,
		});
		await kit.internalAdapter.updateInvoice(invoice.id, {
			payment_intent_id: intent.id,
		});

		const paid = await kit.internalAdapter.payInvoiceIfCurrent(
			invoice.id,
			[InvoiceStatus.OPEN],
			{ paid_at: Math.floor(Date.now() / 1000) },
		);
		assert.ok(paid, "OPEN invoice must settle");
		assert.equal(paid.status, InvoiceStatus.PAID);
		assert.equal(paid.amount_paid, AMOUNT);
		assert.equal(paid.amount_due, 0);

		const row = await rawInvoice(invoice.number);
		assert.ok(row);
		assert.equal(row.status, InvoiceStatus.PAID);
		assert.equal(row.amount_paid, AMOUNT);
		assert.equal(row.amount_due, 0);
	});

	// --- 5. Fix #3 — findInvoicesForDunning ordering + limit + filtering ------

	it("returns only OPEN SEND_INVOICE due invoices, oldest-due first, bounded by limit", async () => {
		const customer = await seedCustomer();

		// Helper: create an invoice and force it into a precise (status, method,
		// due_date) shape via SQL so the scan's filters/ordering are exercised.
		const seedInvoice = async (opts: {
			method: CollectionMethod;
			status: InvoiceStatus;
			dueOffsetDays: number; // negative = in the past
		}) => {
			const inv = await kit.internalAdapter.createInvoice({
				customer_id: customer.id,
				collection_method: opts.method,
			});
			await kit.pool.query(
				`update invoices
             set status = $1,
                 due_date = now() + ($2 || ' days')::interval
           where number = $3`,
				[opts.status, String(opts.dueOffsetDays), inv.number],
			);
			return inv;
		};

		// Four OPEN + SEND_INVOICE, all past due, with DISTINCT due_dates.
		const oldest = await seedInvoice({
			method: CollectionMethod.SEND_INVOICE,
			status: InvoiceStatus.OPEN,
			dueOffsetDays: -10,
		});
		const secondOldest = await seedInvoice({
			method: CollectionMethod.SEND_INVOICE,
			status: InvoiceStatus.OPEN,
			dueOffsetDays: -8,
		});
		await seedInvoice({
			method: CollectionMethod.SEND_INVOICE,
			status: InvoiceStatus.OPEN,
			dueOffsetDays: -5,
		});
		await seedInvoice({
			method: CollectionMethod.SEND_INVOICE,
			status: InvoiceStatus.OPEN,
			dueOffsetDays: -1,
		});
		// Excluded rows: (a) auto-charge past due, (b) PAID, (c) VOID, (d) future.
		await seedInvoice({
			method: CollectionMethod.CHARGE_AUTOMATICALLY,
			status: InvoiceStatus.OPEN,
			dueOffsetDays: -6,
		});
		await seedInvoice({
			method: CollectionMethod.SEND_INVOICE,
			status: InvoiceStatus.PAID,
			dueOffsetDays: -7,
		});
		await seedInvoice({
			method: CollectionMethod.SEND_INVOICE,
			status: InvoiceStatus.VOID,
			dueOffsetDays: -4,
		});
		await seedInvoice({
			method: CollectionMethod.SEND_INVOICE,
			status: InvoiceStatus.OPEN,
			dueOffsetDays: 30, // beyond `before`
		});

		const before = new Date(Date.now() + 1 * MS_PER_DAY);
		const limit = 2;
		const results = await kit.internalAdapter.findInvoicesForDunning(
			before,
			limit,
		);

		assert.equal(results.length, limit, "must honor the DB limit");
		// Every result satisfies the three filters.
		for (const inv of results) {
			assert.equal(inv.status, InvoiceStatus.OPEN);
			assert.equal(inv.collection_method, CollectionMethod.SEND_INVOICE);
			assert.ok(
				inv.due_date !== null && inv.due_date * 1000 <= before.getTime(),
				"due_date must be at or before `before`",
			);
		}
		// Ordered by due_date ASC.
		assert.ok(
			(results[0]!.due_date ?? 0) <= (results[1]!.due_date ?? 0),
			"results must be ordered oldest-due first",
		);
		// The limited slice is the OLDEST-due pair (no earliest-due starvation).
		const returnedNumbers = results.map((r) => r.number);
		assert.deepEqual(
			returnedNumbers,
			[oldest.number, secondOldest.number],
			"the two returned invoices must be the two oldest-due ones",
		);
	});

	// --- 6. State transitions -------------------------------------------------

	it("markUncollectible is a CAS OPEN->UNCOLLECTIBLE and a no-op otherwise", async () => {
		const customer = await seedCustomer();

		const open = await kit.internalAdapter.createInvoice({
			customer_id: customer.id,
			collection_method: CollectionMethod.SEND_INVOICE,
		});
		await kit.internalAdapter.finalizeInvoice(open.id); // -> OPEN
		const marked = await kit.internalAdapter.markUncollectible(open.id);
		assert.ok(marked, "OPEN invoice must transition");
		assert.equal(marked.status, InvoiceStatus.UNCOLLECTIBLE);

		// Second attempt: already UNCOLLECTIBLE, CAS misses -> null.
		const again = await kit.internalAdapter.markUncollectible(open.id);
		assert.equal(again, null, "non-OPEN invoice must yield null (CAS miss)");

		// A DRAFT invoice is not OPEN either -> null.
		const draft = await kit.internalAdapter.createInvoice({
			customer_id: customer.id,
			collection_method: CollectionMethod.SEND_INVOICE,
		});
		const draftMark = await kit.internalAdapter.markUncollectible(draft.id);
		assert.equal(draftMark, null, "DRAFT invoice must not be marked");
	});

	it("updateInvoicePaymentAttempt persists attempt_count and stores next_payment_attempt (seconds) as a timestamp", async () => {
		const customer = await seedCustomer();
		const invoice = await kit.internalAdapter.createInvoice({
			customer_id: customer.id,
			collection_method: CollectionMethod.SEND_INVOICE,
		});

		const nextSeconds = Math.floor(Date.now() / 1000) + 3 * 24 * 60 * 60;
		await kit.internalAdapter.updateInvoicePaymentAttempt(invoice.id, {
			attempt_count: 2,
			next_payment_attempt: nextSeconds,
		});

		const row = await rawInvoice(invoice.number);
		assert.ok(row);
		assert.equal(row.attempt_count, 2);
		assert.ok(row.next_payment_attempt, "next_payment_attempt must be stored");
		assert.ok(
			Math.abs(row.next_payment_attempt.getTime() - nextSeconds * 1000) < 1000,
			"stored timestamptz must equal the passed unix seconds * 1000",
		);
	});

	// --- 7. Fix #1 — double-charge DB guard -----------------------------------

	it("forbids a second non-terminal payment_intent for one invoice (payment_intent_open_invoice_idx)", async () => {
		const customer = await seedCustomer();
		const invoice = await kit.internalAdapter.createInvoice({
			customer_id: customer.id,
			collection_method: CollectionMethod.SEND_INVOICE,
		});
		await setBalance(invoice.number, 100_000);
		await kit.internalAdapter.finalizeInvoice(invoice.id);

		// First intent lands at the default REQUIRES_CONFIRMATION (non-terminal).
		const first = await kit.internalAdapter.createPaymentIntent({
			amount: 100_000,
			currency: Currency.KES,
			phone_number: "+254700000000",
			customer_id: customer.id,
			provider: PaymentProviders.DARAJA,
			invoice_id: invoice.id,
		});
		assert.ok(NON_TERMINAL_PI_STATUSES.includes(first.status));

		let rejected = false;
		try {
			await kit.internalAdapter.createPaymentIntent({
				amount: 100_000,
				currency: Currency.KES,
				phone_number: "+254700000000",
				customer_id: customer.id,
				provider: PaymentProviders.DARAJA,
				invoice_id: invoice.id,
			});
		} catch (error) {
			const cause = (
				error as { cause?: { constraint?: string; message?: string } }
			).cause;
			rejected =
				cause?.constraint === "payment_intent_open_invoice_idx" ||
				Boolean(cause?.message?.includes("payment_intent_open_invoice_idx")) ||
				isUniqueConstraintViolation(error);
			if (!rejected) throw error;
		}
		assert.ok(
			rejected,
			"a second non-terminal intent on one invoice must violate payment_intent_open_invoice_idx",
		);

		// The index is partial: once the first intent is terminal, a retry is allowed.
		await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
			first.id,
			NON_TERMINAL_PI_STATUSES,
			{ status: PaymentIntentStatus.FAILED },
		);
		const retry = await kit.internalAdapter.createPaymentIntent({
			amount: 100_000,
			currency: Currency.KES,
			phone_number: "+254700000000",
			customer_id: customer.id,
			provider: PaymentProviders.DARAJA,
			invoice_id: invoice.id,
		});
		assert.ok(
			retry,
			"a fresh intent is allowed once the prior one is terminal (partial index)",
		);
	});

	// --- 8. OPTIONAL: drive the real dunning sweep (reminder path) -------------
	//
	// The reminder branch of handleInvoiceDunningSweep needs only baseURL + a
	// capturing logger + a fake queues.email.add — no Redis/BullMQ. The
	// UNCOLLECTIBLE branch additionally routes through atomicStateChange +
	// runWorkerResourceTransitionEffects (runtime event emission, webhook
	// post-commit, audit) which require a fully-wired PaymentContext; that is
	// disproportionately heavy to fake, so the terminal transition is covered at
	// the adapter level (test 6) and only the reminder path is driven here.
	it("enqueues a reminder for a due invoice and advances the idempotency marker", async () => {
		const customer = await seedCustomer();
		const invoice = await kit.internalAdapter.createInvoice({
			customer_id: customer.id,
			collection_method: CollectionMethod.SEND_INVOICE,
		});
		await kit.internalAdapter.finalizeInvoice(invoice.id); // mints token, -> OPEN
		// Put it exactly at its due date so planDunningAction selects "due".
		await kit.pool.query(
			`update invoices set due_date = now(), customer_email = $1 where number = $2`,
			[`due-${Date.now()}@example.com`, invoice.number],
		);

		const enqueued: Array<{ name: string; data: Record<string, unknown> }> = [];
		const queues = {
			email: {
				add: async (name: string, data: Record<string, unknown>) => {
					enqueued.push({ name, data });
					return { id: "job_1" };
				},
			},
		} as unknown as InternalQueues;

		const warnings: string[] = [];
		const context = {
			baseURL: "https://pay.example.com",
			logger: {
				warn: (message: string) => warnings.push(message),
				info: () => {},
				error: () => {},
				debug: () => {},
			},
		} as unknown as PaymentContext;

		const result = await handleInvoiceDunningSweep(
			context,
			kit.internalAdapter,
			queues,
			kit.adapter,
			DEFAULT_VERSION,
		);

		assert.equal(result.reminded, 1, "one reminder should be sent");
		assert.equal(result.uncollectible, 0);
		assert.equal(enqueued.length, 1, "exactly one email enqueued");
		// enqueueEmail records the full EmailJobData: { type, to, customer_id,
		// data: { ...invoice.reminder payload... } }.
		const emailJob = enqueued[0]!.data as {
			type: string;
			data: { stage?: string; invoice_number?: string };
		};
		assert.equal(emailJob.type, "invoice.reminder");
		assert.equal(emailJob.data.stage, "due");
		assert.equal(emailJob.data.invoice_number, invoice.number);
		assert.equal(warnings.length, 0, "a well-configured sweep must not warn");

		// Idempotency marker advanced past the "due" stage (index 1 -> count 2).
		const row = await rawInvoice(invoice.number);
		assert.ok(row);
		assert.equal(row.attempt_count, 2);

		// A second immediate sweep is idempotent: no duplicate reminder.
		const second = await handleInvoiceDunningSweep(
			context,
			kit.internalAdapter,
			queues,
			kit.adapter,
			DEFAULT_VERSION,
		);
		assert.equal(second.reminded, 0, "re-run must not resend the same stage");
		assert.equal(enqueued.length, 1);
	});
});
