import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import { AuditActor, CreditNoteOutcome, Currency } from "@senly/shared";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { createCreditNote } from "@/core/api/routes/credit-notes/index";
import { createRefund } from "@/core/api/routes/refunds/index";
import { voidCreditNote } from "@/core/credit-notes/credit-notes";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { billingFuzzSeed } from "@/test-support/billing-fuzz";
import { createSettlementFixture } from "@/test-support/configured-settlement";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import { integrationUnavailableReason } from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const {
	provider,
	settlementRegistry: paymentRegistry,
	createSettlementDatabase,
	settleConfiguredPrompt,
} = await createSettlementFixture();
const TOTAL = 174_000;
const TAX = 24_000;
const RUNS = 1_000;

const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

const writer = {
	apiVersion: DEFAULT_VERSION,
	audit: { actor_type: AuditActor.API },
};

type Operation =
	| { kind: "pay"; units: number }
	| { kind: "balance"; units: number }
	| { kind: "note"; amount: number; viaRefund: boolean }
	| { kind: "refund"; amount: number; intent: number }
	| { kind: "failRefund"; pick: number }
	| { kind: "voidNote"; pick: number };

const amountArbitrary = fc.oneof(
	fc.integer({ min: 1, max: TOTAL }),
	fc.integer({ min: 1, max: TOTAL / 100 }).map((units) => units * 100),
	fc.constantFrom(87_000, 100_000, 74_000, 24_000, 12_000, TOTAL),
);

const operationArbitrary: fc.Arbitrary<Operation> = fc.oneof(
	fc.record({
		kind: fc.constant("pay" as const),
		units: fc.integer({ min: 1, max: TOTAL / 100 }),
	}),
	fc.record({
		kind: fc.constant("balance" as const),
		units: fc.integer({ min: 1, max: TOTAL / 100 }),
	}),
	fc.record({
		kind: fc.constant("note" as const),
		amount: amountArbitrary,
		viaRefund: fc.boolean(),
	}),
	fc.record({
		kind: fc.constant("refund" as const),
		amount: amountArbitrary,
		intent: fc.nat(5),
	}),
	fc.record({ kind: fc.constant("failRefund" as const), pick: fc.nat(5) }),
	fc.record({ kind: fc.constant("voidNote" as const), pick: fc.nat(5) }),
);

describe.skipIf(skip !== null)(
	"credit room under random sequences of payments, credits, refunds and voids (real PostgreSQL)",
	() => {
		setDefaultTimeout(1_800_000);
		let kit: TestDatabase;
		let context: PaymentContext;
		let seq = 0;

		beforeAll(async () => {
			const secret = randomUUID();
			kit = await createSettlementDatabase(() => context, secret);
			context = partialFake<PaymentContext & { requestId: string }>({
				options: {
					version: DEFAULT_VERSION,
					redis: { get: async () => null, set: async () => {} },
				},
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: {
					payment: { add: async (name: string) => ({ id: name }) },
				},
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "credit-room-random",
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
				paymentRegistry,
				secret,
			});
		}, 180_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		const seedInvoice = async () => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `room-${seq}-${randomUUID()}@example.com`,
				first_name: "Achieng",
				phone_number: `+2547${String(10_000_000 + seq)}`,
			});
			const invoiceId = randomUUID();
			await kit.pool.query(
				`insert into invoices
				   (currency, id, number, customer_id, status, subtotal, tax, total, amount_due,
				    finalized_at, updated_at)
				 values ('KES', $1, $2, $3, 'OPEN', $4, $5, $6, $6, now(), now())`,
				[
					invoiceId,
					`INV-ROOM-${seq}`,
					stripPrefix(customer.id),
					TOTAL - TAX,
					TAX,
					TOTAL,
				],
			);
			return { customerId: customer.id, invoiceId };
		};

		const invoiceRow = async (invoiceId: string) =>
			(
				await kit.pool.query<{
					status: string;
					amount_due: number;
				}>("select status, amount_due::int from invoices where id = $1", [
					invoiceId,
				])
			).rows[0]!;

		const pay = async (
			invoice: { customerId: string; invoiceId: string },
			units: number,
		) => {
			const row = await invoiceRow(invoice.invoiceId);
			const amount = Math.min(
				units * 100,
				Math.floor(row.amount_due / 100) * 100,
			);
			if (row.status !== "OPEN" || amount <= 0) return;
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount,
				currency: Currency.KES,
				phone_number: "+254700500001",
				customer_id: invoice.customerId,
				provider: provider.id,
				invoice_id: invoice.invoiceId,
			});
			const confirmed = await kit.internalAdapter.confirmPaymentIntent(
				intent.id,
			);
			if (!confirmed) throw new Error("Could not confirm invoice payment");
			await settleConfiguredPrompt(context, {
				provider: provider.id,
				provider_account_id: "600000",
				payment_intent_id: stripPrefix(intent.id),
				provider_transaction_id: randomUUID(),
				provider_receipt_number: randomUUID(),
				provider_event_id: randomUUID(),
				provider_event_payload_hash: randomUUID(),
				result_code: 0,
				result_description: "Success",
				amount,
			});
			expect((await invoiceRow(invoice.invoiceId)).amount_due).toBe(
				row.amount_due - amount,
			);
		};

		const applyBalance = async (invoiceId: string, units: number) => {
			const row = await invoiceRow(invoiceId);
			const amount = Math.min(units * 100, row.amount_due);
			if (row.status !== "OPEN" || amount <= 0) return;
			await kit.pool.query(
				`update invoices
				    set amount_paid = amount_paid + $2,
				        amount_due = amount_due - $2,
				        status = case when amount_due - $2 = 0 then 'PAID' else status end,
				        paid_at = case when amount_due - $2 = 0 then now() else paid_at end,
				        balance_applied = balance_applied + $2,
				        updated_at = now()
				  where id = $1`,
				[invoiceId, amount],
			);
		};

		const intentsOf = async (invoiceId: string) =>
			(
				await kit.pool.query<{ id: string }>(
					`select id from payment_intents
					  where invoice_id = $1 and status = 'SUCCEEDED'
					  order by id`,
					[invoiceId],
				)
			).rows.map((row) => row.id);

		const refundsOf = async (invoiceId: string) =>
			(
				await kit.pool.query<{ id: string; status: string }>(
					`select r.id, r.status
					   from refunds r join payment_intents p on p.id = r.payment_intent_id
					  where p.invoice_id = $1
					  order by r.id`,
					[invoiceId],
				)
			).rows;

		const issuedNotesOf = async (invoiceId: string) =>
			(
				await kit.pool.query<{ id: string }>(
					`select id from credit_notes
					  where invoice_id = $1 and status = 'ISSUED' and outcome <> 'REFUND'
					  order by id`,
					[invoiceId],
				)
			).rows.map((row) => row.id);

		const accepted = {
			balanceNote: 0,
			refundNote: 0,
			reduceNote: 0,
			refund: 0,
			voided: 0,
		};

		const attempt = async <T>(
			run: () => Promise<T>,
			kind?: keyof typeof accepted,
		) => {
			try {
				await run();
				if (kind) accepted[kind] += 1;
			} catch (error) {
				const cause = error instanceof EndpointError ? error.cause : error;
				if (!(cause instanceof ApiError)) throw cause;
			}
		};

		const apply = async (
			invoice: { customerId: string; invoiceId: string },
			operation: Operation,
		) => {
			const prefixedInvoice = addPrefix("invoices", invoice.invoiceId);
			if (operation.kind === "pay") {
				await pay(invoice, operation.units);
			} else if (operation.kind === "balance") {
				await applyBalance(invoice.invoiceId, operation.units);
			} else if (operation.kind === "note") {
				const row = await invoiceRow(invoice.invoiceId);
				const outcome =
					row.status === "OPEN"
						? CreditNoteOutcome.REDUCE_AMOUNT_DUE
						: operation.viaRefund
							? CreditNoteOutcome.REFUND
							: CreditNoteOutcome.CUSTOMER_BALANCE;
				// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
				const creditNoteRoute = createCreditNote(
					rateLimiters,
				) as DirectEndpoint;
				await attempt(
					() =>
						creditNoteRoute({
							body: {
								invoice_id: prefixedInvoice,
								amount: operation.amount,
								outcome,
							},
							context,
							request: new Request("https://merchant.example.com", {
								method: "POST",
								headers: { "idempotency-key": randomUUID() },
							}),
							asResponse: true,
						}),
					outcome === CreditNoteOutcome.REDUCE_AMOUNT_DUE
						? "reduceNote"
						: outcome === CreditNoteOutcome.REFUND
							? "refundNote"
							: "balanceNote",
				);
			} else if (operation.kind === "refund") {
				const intents = await intentsOf(invoice.invoiceId);
				if (intents.length === 0) return;
				const intent = intents[operation.intent % intents.length]!;
				// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
				const refundRoute = createRefund(rateLimiters) as DirectEndpoint;
				await attempt(
					() =>
						refundRoute({
							body: {
								payment_intent_id: addPrefix("payment_intents", intent),
								amount: operation.amount,
							},
							context,
							request: new Request("https://merchant.example.com", {
								method: "POST",
								headers: { "idempotency-key": randomUUID() },
							}),
							asResponse: true,
						}),
					"refund",
				);
			} else if (operation.kind === "failRefund") {
				const refunds = (await refundsOf(invoice.invoiceId)).filter(
					(refund) => refund.status === "PENDING",
				);
				if (refunds.length === 0) return;
				await kit.pool.query(
					"update refunds set status = 'FAILED', failed_at = now() where id = $1",
					[refunds[operation.pick % refunds.length]!.id],
				);
			} else {
				const notes = await issuedNotesOf(invoice.invoiceId);
				if (notes.length === 0) return;
				await attempt(
					() =>
						voidCreditNote(
							kit.internalAdapter,
							kit.adapter,
							addPrefix("credit_notes", notes[operation.pick % notes.length]!),
							writer,
						),
					"voided",
				);
			}
		};

		const figures = async (invoiceId: string) =>
			(
				await kit.pool.query<{
					amount_paid: number;
					tax: number;
					total: number;
					amount_credited: number;
					amount_due: number;
					returned_to_balance: number;
					refunds_held: number;
					credit_note_tax: number;
				}>(
					`select i.amount_paid::int, i.tax::int, i.total::int,
					        i.amount_credited::int, i.amount_due::int,
					        (select coalesce(sum(c.amount), 0)::int from credit_notes c
					          where c.invoice_id = i.id and c.status = 'ISSUED'
					            and c.outcome = 'CUSTOMER_BALANCE') as returned_to_balance,
					        (select coalesce(sum(r.amount), 0)::int
					           from refunds r join payment_intents p on p.id = r.payment_intent_id
					          where p.invoice_id = i.id
					            and r.status not in ('FAILED', 'CANCELED')) as refunds_held,
					        (select coalesce(sum(c.tax), 0)::int from credit_notes c
					          where c.invoice_id = i.id and c.status = 'ISSUED') as credit_note_tax
					   from invoices i where i.id = $1`,
					[invoiceId],
				)
			).rows[0]!;

		test(`over ${RUNS} random sequences the money returned never exceeds the money paid and the VAT credited never exceeds the VAT charged`, async () => {
			await fc.assert(
				fc.asyncProperty(
					fc.array(operationArbitrary, { minLength: 1, maxLength: 12 }),
					async (operations) => {
						const invoice = await seedInvoice();
						for (const operation of operations) {
							await apply(invoice, operation);
							const row = await figures(invoice.invoiceId);
							const returned = row.returned_to_balance + row.refunds_held;
							expect(returned).toBeLessThanOrEqual(row.amount_paid);
							expect(row.credit_note_tax).toBeLessThanOrEqual(row.tax);
							expect(row.amount_credited).toBeLessThanOrEqual(row.total);
							expect(row.amount_due).toBeGreaterThanOrEqual(0);
						}
					},
				),
				{ seed: billingFuzzSeed(69052), numRuns: RUNS, endOnFailure: true },
			);
			for (const [kind, count] of Object.entries(accepted)) {
				expect(count, kind).toBeGreaterThan(0);
			}
		}, 1_800_000);
	},
);
