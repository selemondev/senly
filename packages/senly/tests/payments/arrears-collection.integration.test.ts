import assert from "node:assert/strict";

import {
	CollectionMethod,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
} from "@senly/shared";
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import { handleInvoiceDunningSweep } from "@/core/queue/workers/invoices";
import { DEFAULT_DUNNING_CONFIG } from "@/core/subscriptions/retry-policy";
import type { PaymentContext } from "@/core/types/context";
import type {
	EmailJobData,
	InternalQueues,
} from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { partialFake } from "@/test-support/partial-fake";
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

describe.skipIf(skip !== null)(
	"arrears email-link collection (real Postgres)",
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

		const rawInvoice = async (invoiceId: string) => {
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
			}>(
				`select *, amount_paid::int as amount_paid, amount_due::int as amount_due, total::int as total from invoices where id = $1`,
				[stripPrefix(invoiceId)],
			);
			return rows[0];
		};

		const setBalance = async (invoiceId: string, amount: number) => {
			await kit.pool.query(
				`update invoices set subtotal = $1, total = $1, amount_due = $1 where id = $2`,
				[amount, stripPrefix(invoiceId)],
			);
		};

		it("stamps payment_token + due_date on finalize for SEND_INVOICE and neither for CHARGE_AUTOMATICALLY", async () => {
			const customer = await seedCustomer();

			const sendInvoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 5,
			});
			await setBalance(sendInvoice.id, 10_000);
			const finalizedSend = await kit.internalAdapter.finalizeInvoice(
				sendInvoice.id,
			);
			assert.ok(
				finalizedSend,
				"SEND_INVOICE finalize should return the invoice",
			);
			assert.equal(finalizedSend.status, InvoiceStatus.OPEN);
			assert.notEqual(finalizedSend.due_date, null, "due_date must be set");

			const sendRow = await rawInvoice(sendInvoice.id);
			assert.ok(sendRow);
			assert.ok(
				sendRow.payment_token,
				"SEND_INVOICE must mint a payment_token at finalize",
			);
			assert.notEqual(sendRow.due_date, null);

			const autoInvoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
				days_until_due: 5,
			});
			await setBalance(autoInvoice.id, 10_000);
			const finalizedAuto = await kit.internalAdapter.finalizeInvoice(
				autoInvoice.id,
			);
			assert.ok(finalizedAuto);
			assert.equal(finalizedAuto.status, InvoiceStatus.OPEN);

			const autoRow = await rawInvoice(autoInvoice.id);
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

		it("re-anchors a stale due_date to the future at finalize (never born-overdue)", async () => {
			const customer = await seedCustomer();
			const invoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});

			await kit.pool.query(
				`update invoices
           set created_at = now() - interval '30 days',
               due_date   = now() - interval '23 days'
         where id = $1`,
				[stripPrefix(invoice.id)],
			);

			const before = Date.now();
			const finalized = await kit.internalAdapter.finalizeInvoice(invoice.id);
			const afterFinalize = Date.now();
			assert.ok(finalized);

			const row = await rawInvoice(invoice.id);
			assert.ok(row);
			assert.ok(row.due_date, "due_date must still be set");
			assert.ok(
				row.due_date.getTime() > afterFinalize,
				`re-anchored due_date (${row.due_date.toISOString()}) must be in the FUTURE, not born-overdue`,
			);
			const expected = before + 7 * MS_PER_DAY;
			assert.ok(
				Math.abs(row.due_date.getTime() - expected) < 5 * 60 * 1000,
				"re-anchor should preserve the caller's 7-day interval from finalize",
			);
		});

		it("leaves an already-future due_date UNCHANGED at finalize", async () => {
			const customer = await seedCustomer();
			const invoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});

			const beforeRow = await rawInvoice(invoice.id);
			assert.ok(beforeRow);
			assert.ok(
				beforeRow.due_date && beforeRow.due_date.getTime() > Date.now(),
			);

			await kit.internalAdapter.finalizeInvoice(invoice.id);

			const afterRow = await rawInvoice(invoice.id);
			assert.ok(afterRow);
			assert.equal(
				afterRow.due_date?.getTime(),
				beforeRow.due_date?.getTime(),
				"a future due_date (subscriptions / prompt finalize) must not move",
			);
		});

		it("round-trips the minted payment token both directions and rejects a bogus one", async () => {
			const customer = await seedCustomer();
			const invoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
			});
			const finalized = await kit.internalAdapter.finalizeInvoice(invoice.id);

			const token = await kit.internalAdapter.findInvoicePaymentToken(
				invoice.id,
			);
			assert.ok(token, "finalize must have minted a token");

			const byToken =
				await kit.internalAdapter.findInvoiceByPaymentToken(token);
			assert.ok(byToken, "token must resolve back to an invoice");
			assert.equal(byToken.id, invoice.id);
			assert.equal(byToken.number, finalized?.number);

			const bogus =
				await kit.internalAdapter.findInvoiceByPaymentToken(
					"pay_does_not_exist",
				);
			assert.equal(bogus, null, "an unknown token must resolve to null");
		});

		it("settles a finalized SEND_INVOICE invoice to PAID via payInvoiceIfCurrent", async () => {
			const AMOUNT = 250_000;
			const customer = await seedCustomer();
			const invoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
			});
			await setBalance(invoice.id, AMOUNT);
			const finalized = await kit.internalAdapter.finalizeInvoice(invoice.id);
			assert.ok(finalized);
			assert.equal(finalized.status, InvoiceStatus.OPEN);
			assert.equal(finalized.amount_due, AMOUNT);

			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: finalized.amount_due,
				currency: Currency.KES,
				phone_number: "+254700000000",
				customer_id: customer.id,
				provider: "DARAJA",
				invoice_id: invoice.id,
			});
			await kit.internalAdapter.updateInvoice(invoice.id, {
				payment_intent_id: intent.id,
			});

			const paid = await kit.internalAdapter.payInvoiceIfCurrent(
				invoice.id,
				[InvoiceStatus.OPEN],
				{ amount_paid: intent.amount, paid_at: Math.floor(Date.now() / 1000) },
			);
			assert.ok(paid, "OPEN invoice must settle");
			assert.equal(paid.invoice.status, InvoiceStatus.PAID);
			assert.equal(paid.invoice.amount_paid, AMOUNT);
			assert.equal(paid.invoice.amount_due, 0);
			assert.equal(paid.unapplied, 0);

			const row = await rawInvoice(invoice.id);
			assert.ok(row);
			assert.equal(row.status, InvoiceStatus.PAID);
			assert.equal(row.amount_paid, AMOUNT);
			assert.equal(row.amount_due, 0);
		});

		it("returns only OPEN SEND_INVOICE due invoices, oldest-due first, bounded by limit", async () => {
			const customer = await seedCustomer();

			const seedInvoice = async (opts: {
				method: CollectionMethod;
				status: InvoiceStatus;
				dueOffsetDays: number;
			}) => {
				const inv = await kit.internalAdapter.createInvoice({
					currency: "KES",
					customer_id: customer.id,
					collection_method: opts.method,
				});
				await kit.pool.query(
					`update invoices
             set status = $1,
                 due_date = now() + ($2 || ' days')::interval
           where id = $3`,
					[opts.status, String(opts.dueOffsetDays), stripPrefix(inv.id)],
				);
				return inv;
			};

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
				dueOffsetDays: 30,
			});

			const before = new Date(Date.now() + 1 * MS_PER_DAY);
			const limit = 2;
			const results = await kit.internalAdapter.findInvoicesForDunning(
				before,
				limit,
			);

			assert.equal(results.length, limit, "must honor the DB limit");
			for (const inv of results) {
				assert.equal(inv.status, InvoiceStatus.OPEN);
				assert.equal(inv.collection_method, CollectionMethod.SEND_INVOICE);
				assert.ok(
					inv.due_date !== null && inv.due_date * 1000 <= before.getTime(),
					"due_date must be at or before `before`",
				);
			}
			assert.ok(
				(results[0]!.due_date ?? 0) <= (results[1]!.due_date ?? 0),
				"results must be ordered oldest-due first",
			);
			const returnedIds = results.map((r) => r.id);
			assert.deepEqual(
				returnedIds,
				[oldest.id, secondOldest.id],
				"the two returned invoices must be the two oldest-due ones",
			);
		});

		it("markUncollectible is a CAS OPEN->UNCOLLECTIBLE and a no-op otherwise", async () => {
			const customer = await seedCustomer();

			const open = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
			});
			await setBalance(open.id, 10_000);
			await kit.internalAdapter.finalizeInvoice(open.id);
			const marked = await kit.internalAdapter.markUncollectible(open.id);
			assert.ok(marked, "OPEN invoice must transition");
			assert.equal(marked.status, InvoiceStatus.UNCOLLECTIBLE);

			const again = await kit.internalAdapter.markUncollectible(open.id);
			assert.equal(again, null, "non-OPEN invoice must yield null (CAS miss)");

			const draft = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
			});
			const draftMark = await kit.internalAdapter.markUncollectible(draft.id);
			assert.equal(draftMark, null, "DRAFT invoice must not be marked");
		});

		it("updateInvoicePaymentAttempt persists attempt_count and stores next_payment_attempt (seconds) as a timestamp", async () => {
			const customer = await seedCustomer();
			const invoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
			});

			const nextSeconds = Math.floor(Date.now() / 1000) + 3 * 24 * 60 * 60;
			await kit.internalAdapter.updateInvoicePaymentAttempt(invoice.id, {
				attempt_count: 2,
				next_payment_attempt: nextSeconds,
			});

			const row = await rawInvoice(invoice.id);
			assert.ok(row);
			assert.equal(row.attempt_count, 2);
			assert.ok(
				row.next_payment_attempt,
				"next_payment_attempt must be stored",
			);
			assert.ok(
				Math.abs(row.next_payment_attempt.getTime() - nextSeconds * 1000) <
					1000,
				"stored timestamptz must equal the passed unix seconds * 1000",
			);
		});

		it("forbids a second non-terminal payment_intent for one invoice (payment_intent_open_invoice_idx)", async () => {
			const customer = await seedCustomer();
			const invoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
			});
			await setBalance(invoice.id, 100_000);
			await kit.internalAdapter.finalizeInvoice(invoice.id);

			const first = await kit.internalAdapter.createPaymentIntent({
				amount: 100_000,
				currency: Currency.KES,
				phone_number: "+254700000000",
				customer_id: customer.id,
				provider: "DARAJA",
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
					provider: "DARAJA",
					invoice_id: invoice.id,
				});
			} catch (error) {
				// SAFETY: database driver errors optionally expose a structured cause with constraint and message.
				const errorWithCause = error as {
					cause?: { constraint?: string; message?: string };
				};
				const cause = errorWithCause.cause;
				rejected =
					cause?.constraint === "payment_intent_open_invoice_idx" ||
					Boolean(
						cause?.message?.includes("payment_intent_open_invoice_idx"),
					) ||
					isUniqueConstraintViolation(error);
				if (!rejected) throw error;
			}
			assert.ok(
				rejected,
				"a second non-terminal intent on one invoice must violate payment_intent_open_invoice_idx",
			);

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
				provider: "DARAJA",
				invoice_id: invoice.id,
			});
			assert.ok(
				retry,
				"a fresh intent is allowed once the prior one is terminal (partial index)",
			);
		});

		// The UNCOLLECTIBLE branch needs a fully wired PaymentContext, so it is covered at the adapter level instead.
		it("enqueues a reminder for a due invoice and advances the idempotency marker", async () => {
			const customer = await seedCustomer();
			const invoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
			});
			await setBalance(invoice.id, 10_000);
			const finalized = await kit.internalAdapter.finalizeInvoice(invoice.id);
			await kit.pool.query(
				`update invoices set due_date = now(), customer_email = $1 where id = $2`,
				[`due-${Date.now()}@example.com`, stripPrefix(invoice.id)],
			);

			const enqueued: Array<{ name: string; data: EmailJobData }> = [];
			const queues = partialFake<InternalQueues>({
				email: {
					add: async (name: string, data: EmailJobData) => {
						enqueued.push({ name, data });
						return { id: "job_1" };
					},
				},
			});

			const warnings: string[] = [];
			const context = partialFake<PaymentContext>({
				options: {},
				dunning: {
					...DEFAULT_DUNNING_CONFIG,
					retryHours: { start: 0, end: 24 },
				},
				baseURL: "https://pay.example.com",
				logger: {
					warn: (message: string) => warnings.push(message),
					info: () => {},
					error: () => {},
				},
			});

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
			const emailJob = enqueued[0]!.data;
			assert.equal(emailJob.type, "invoice.reminder");
			assert.equal(emailJob.data.stage, "due");
			assert.equal(emailJob.data.invoice_number, finalized?.number);
			assert.equal(warnings.length, 0, "a well-configured sweep must not warn");

			const row = await rawInvoice(invoice.id);
			assert.ok(row);
			assert.equal(row.attempt_count, 2);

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
	},
);
