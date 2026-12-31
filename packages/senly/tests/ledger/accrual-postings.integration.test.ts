import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { daraja } from "@senly/provider/daraja";
import {
	AuditActor,
	CollectionMethod,
	CreditNoteOutcome,
	Currency,
	PaymentIntentStatus,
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

import { runWithTransaction } from "@/core/context";
import { createCreditNote } from "@/core/credit-notes/credit-notes";
import { stripPrefix } from "@/core/db/utils";
import { applySucceededPaymentToInvoice } from "@/core/invoices/settle-invoice";
import {
	invoiceReceivable,
	invoiceOutstandingVat,
	recognizeDueRevenue,
} from "@/core/ledger/accrual";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { postPaymentCapture } from "@/core/payments/capture";
import { postSettledRefund } from "@/core/payments/refund-ledger";
import type { PaymentContext } from "@/core/types/context";
import { KES_DARAJA } from "@/test-support/ledger-network";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import { installCatalog } from "@/test-support/provider-scope";

const skip = integrationUnavailableReason();

const MONTH_MS = 31 * 86_400_000;
const captureContext = partialFake<Pick<PaymentContext, "options" | "logger">>({
	options: {},
	logger: { warn: () => {} },
});

describe.skipIf(skip !== null)("accrual postings (real PostgreSQL)", () => {
	setDefaultTimeout(60_000);
	let kit: TestDatabase;

	let restoreCatalog: (() => void) | undefined;
	beforeAll(async () => {
		restoreCatalog = installCatalog({
			providers: { DARAJA: daraja() },
			mode: "test",
			transfers: [],
		});
		kit = await createTestDatabase();
	}, 120_000);

	afterAll(async () => {
		restoreCatalog?.();
		await kit?.teardown();
	});

	beforeEach(async () => {
		await kit.reset();
	});

	const seedCustomer = () =>
		kit.internalAdapter.createCustomer({
			email: `accrual-${randomUUID()}@example.com`,
			first_name: "Wanjiku",
			phone_number: "+254700000000",
		});

	const seedInvoice = async (
		amount: number,
		period?: { start: Date; end: Date },
		tax = 0,
	) => {
		const customer = await seedCustomer();
		const draft = await kit.internalAdapter.createInvoice({
			currency: "KES",
			customer_id: customer.id,
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 7,
		});
		await kit.internalAdapter.createInvoiceItem({
			invoice_id: draft.id,
			description: "Plan",
			quantity: 1,
			unit_amount: amount,
			currency: Currency.KES,
			...(period && {
				invoice_period_start: period.start,
				invoice_period_end: period.end,
			}),
		});
		if (tax > 0) {
			await kit.pool.query(
				"update invoice_line_items set tax_amount = $2 where invoice_id = $1",
				[stripPrefix(draft.id), tax],
			);
			await kit.pool.query(
				"update invoices set tax = $2, total = $3, amount_due = $3 where id = $1",
				[stripPrefix(draft.id), tax, amount + tax],
			);
		}
		const open = await kit.internalAdapter.finalizeInvoice(draft.id);
		if (!open) throw new Error("finalize returned nothing");
		return { customer, invoice: open };
	};

	const pay = async (
		seeded: { customer: { id: string }; invoice: { id: string } },
		amount: number,
	) => {
		const intent = await kit.internalAdapter.createPaymentIntent({
			amount,
			currency: Currency.KES,
			phone_number: "+254700000000",
			customer_id: seeded.customer.id,
			provider: "DARAJA",
			invoice_id: seeded.invoice.id,
		});
		await runWithTransaction(
			kit.adapter,
			async () => {
				const succeeded =
					await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
						intent.id,
						[PaymentIntentStatus.REQUIRES_CONFIRMATION],
						{
							status: PaymentIntentStatus.SUCCEEDED,
							completed_at: new Date(),
						},
					);
				if (!succeeded) throw new Error("intent did not succeed");
				await postPaymentCapture(
					kit.adapter,
					kit.internalAdapter,
					captureContext,
					intent,
				);
				await applySucceededPaymentToInvoice(kit.internalAdapter, succeeded, {
					apiVersion: "2026-11-26",
					requestId: "test",
					refundUnapplied: true,
				});
			},
			{ requireTransaction: true },
		);
		return intent;
	};

	const settle = async (created: {
		id: string;
		amount: number;
		payment_intent_id: string;
	}) => {
		await runWithTransaction(
			kit.adapter,
			async () => {
				await kit.internalAdapter.updateRefundStatusIfCurrent(
					created.id,
					[RefundStatus.PROCESSING],
					{ status: RefundStatus.SUCCEEDED, succeeded_at: new Date() },
				);
				await postSettledRefund(
					kit.adapter,
					kit.internalAdapter,
					{ ...created, ...KES_DARAJA },
					0,
				);
			},
			{ requireTransaction: true },
		);
	};

	const refund = async (
		seeded: { customer: { id: string } },
		intent: { id: string },
		amount: number,
	) => {
		const created = await kit.internalAdapter.createRefund({
			payment_intent_id: intent.id,
			customer_id: seeded.customer.id,
			amount,
			currency: Currency.KES,
			provider: "DARAJA",
		});
		await kit.internalAdapter.updateRefundStatusIfCurrent(
			created.id,
			[RefundStatus.PENDING],
			{ status: RefundStatus.PROCESSING },
		);
		await settle(created);
	};

	const balances = async () => {
		const { rows } = await kit.pool.query<{
			account: string;
			balance: string;
		}>(
			`select account,
				        sum(case when direction = 'CREDIT' then amount else -amount end)::text as balance
				   from ledger_entries
				  group by account`,
		);
		const byAccount = new Map(
			rows.map((row) => [row.account, Number(row.balance)]),
		);
		return {
			receivable: 0 - (byAccount.get("CUSTOMER_RECEIVABLE") ?? 0),
			revenue: byAccount.get("REVENUE") ?? 0,
			deferred: byAccount.get("DEFERRED_REVENUE") ?? 0,
			refundsPayable: byAccount.get("REFUNDS_PAYABLE") ?? 0,
			vat: byAccount.get("VAT_PAYABLE") ?? 0,
			clearing: 0 - (byAccount.get("PROVIDER_CLEARING") ?? 0),
		};
	};

	const expectCleanLedger = async () =>
		expect(await checkLedgerConservation(kit.adapter)).toEqual([]);

	test("an invoice and its VAT can be read through a single-query connection", async () => {
		const { invoice } = await seedInvoice(100000, undefined, 16000);
		let busy = false;
		async function singleQuery<T>(read: () => Promise<T>): Promise<T> {
			if (busy) throw new Error("Overlapping queries on one connection");
			busy = true;
			try {
				return await read();
			} finally {
				busy = false;
			}
		}
		const connection: TestDatabase["adapter"] = {
			...kit.adapter,
			findMany: (query) => singleQuery(() => kit.adapter.findMany(query)),
			sumBy: (query) => singleQuery(() => kit.adapter.sumBy(query)),
		};
		const id = stripPrefix(invoice.id);
		expect(await invoiceReceivable(connection, id)).toBe(100000);
		expect(await invoiceOutstandingVat(connection, id)).toBe(0);
	});

	test("a finalized invoice posts a receivable and its payment clears it", async () => {
		const seeded = await seedInvoice(3_000_000);

		expect(await balances()).toMatchObject({
			receivable: 3_000_000,
			revenue: 3_000_000,
			deferred: 0,
		});
		await expectCleanLedger();

		await pay(seeded, 3_000_000);

		expect(await balances()).toMatchObject({
			receivable: 0,
			revenue: 3_000_000,
			deferred: 0,
			clearing: 3_000_000,
		});
		await expectCleanLedger();
	});

	test("a partial payment clears only the part it paid", async () => {
		const seeded = await seedInvoice(3_000_000);

		await pay(seeded, 1_000_000);

		expect(await balances()).toMatchObject({
			receivable: 2_000_000,
			revenue: 3_000_000,
		});
		await expectCleanLedger();
	});

	test("an invoice marked paid while the ledger still holds part of it unpaid gives one finding naming the invoice", async () => {
		const seeded = await seedInvoice(150_000);
		await pay(seeded, 100_000);
		await kit.pool.query(
			"update invoices set status = 'PAID', amount_paid = 150000, amount_due = 0 where id = $1",
			[stripPrefix(seeded.invoice.id)],
		);

		expect(await checkLedgerConservation(kit.adapter)).toEqual([
			{
				invariant: "I17_INVOICE_RECEIVABLE_MATCHES",
				severity: "CRITICAL",
				detail:
					"an invoice is marked paid but the ledger still holds part of it unpaid",
				evidence: {
					invoiceId: stripPrefix(seeded.invoice.id),
					status: "PAID",
					amountPaid: 150_000,
					amountDue: 0,
					ledgerReceivable: 50_000,
				},
			},
		]);

		await kit.pool.query(
			"update invoices set status = 'OPEN', amount_paid = 100000, amount_due = 50000 where id = $1",
			[stripPrefix(seeded.invoice.id)],
		);
		await expectCleanLedger();
	});

	test("an invoice that still shows an amount due after the ledger was paid in full gives a finding", async () => {
		const seeded = await seedInvoice(150_000);
		await pay(seeded, 150_000);
		await kit.pool.query(
			"update invoices set status = 'OPEN', amount_paid = 100000, amount_due = 50000 where id = $1",
			[stripPrefix(seeded.invoice.id)],
		);

		expect(
			(await checkLedgerConservation(kit.adapter)).map(
				(violation) => violation.detail,
			),
		).toEqual([
			"the ledger holds an invoice as paid but the invoice still shows an amount due",
		]);
	});

	test("a paid invoice whose amount paid is edited by hand gives a finding with both amounts", async () => {
		const seeded = await seedInvoice(150_000);
		await pay(seeded, 150_000);
		await kit.pool.query(
			"update invoices set amount_paid = 100000 where id = $1",
			[stripPrefix(seeded.invoice.id)],
		);

		expect(
			(await checkLedgerConservation(kit.adapter)).map((violation) => ({
				detail: violation.detail,
				evidence: violation.evidence,
			})),
		).toEqual([
			{
				detail:
					"a paid invoice's amount paid differs from its total less credit notes",
				evidence: {
					invoiceId: stripPrefix(seeded.invoice.id),
					status: "PAID",
					amountPaid: 100_000,
					payable: 150_000,
					ledgerReceivable: 0,
				},
			},
		]);
	});

	test("a prepaid plan of KES 120,000 for 12 months earns KES 10,000 a month and defers the rest", async () => {
		const start = new Date(Date.now() - 3_600_000);
		const end = new Date(start);
		end.setUTCFullYear(end.getUTCFullYear() + 1);
		const seeded = await seedInvoice(12_000_000, { start, end });

		expect(await balances()).toMatchObject({
			receivable: 12_000_000,
			revenue: 1_000_000,
			deferred: 11_000_000,
		});
		await expectCleanLedger();

		for (let month = 1; month <= 11; month += 1) {
			const recognized = await recognizeDueRevenue(
				kit.adapter,
				new Date(start.getTime() + month * MONTH_MS + 86_400_000),
			);
			expect(recognized).toBeGreaterThanOrEqual(1);
			expect(await balances()).toMatchObject({
				revenue: (month + 1) * 1_000_000,
				deferred: (11 - month) * 1_000_000,
			});
		}
		await expectCleanLedger();

		const { rows } = await kit.pool.query<{ amount: string }>(
			`select amount from ledger_entries
				  where source_type = 'revenue_recognition' and account = 'REVENUE'`,
		);
		expect(rows).toHaveLength(11);
		expect(rows.every((row) => Number(row.amount) === 1_000_000)).toBe(true);
		expect(
			await recognizeDueRevenue(
				kit.adapter,
				new Date(start.getTime() + 24 * MONTH_MS),
			),
		).toBe(0);
		void seeded;
	});

	test("a refund of a prepaid plan returns the deferred revenue first and stops recognition", async () => {
		const start = new Date(Date.now() - 3_600_000);
		const end = new Date(start);
		end.setUTCFullYear(end.getUTCFullYear() + 1);
		const seeded = await seedInvoice(12_000_000, { start, end });
		const intent = await pay(seeded, 12_000_000);

		await refund(seeded, intent, 6_000_000);

		expect(await balances()).toMatchObject({
			receivable: 0,
			revenue: 1_000_000,
			deferred: 5_000_000,
		});
		await expectCleanLedger();

		await refund(seeded, intent, 6_000_000);

		expect(await balances()).toMatchObject({ revenue: 0, deferred: 0 });
		expect(
			await recognizeDueRevenue(
				kit.adapter,
				new Date(start.getTime() + 24 * MONTH_MS),
			),
		).toBe(0);
		await expectCleanLedger();
	});

	test("voiding an unpaid invoice reverses its receivable, revenue and deferred revenue", async () => {
		const start = new Date(Date.now() - 3_600_000);
		const end = new Date(start);
		end.setUTCFullYear(end.getUTCFullYear() + 1);
		const seeded = await seedInvoice(12_000_000, { start, end });

		await kit.internalAdapter.voidInvoice(stripPrefix(seeded.invoice.id));

		expect(await balances()).toMatchObject({
			receivable: 0,
			revenue: 0,
			deferred: 0,
		});
		await expectCleanLedger();
	});

	test("voiding an invoice that took a partial payment reverses the unpaid remainder and returns the paid part", async () => {
		const seeded = await seedInvoice(3_000_000);
		await pay(seeded, 1_000_000);

		await kit.internalAdapter.voidInvoice(stripPrefix(seeded.invoice.id));
		await kit.internalAdapter.returnAppliedInvoiceBalance(
			stripPrefix(seeded.invoice.id),
			{ apiVersion: "2026-11-26" },
		);

		expect(await balances()).toMatchObject({
			receivable: 0,
			revenue: 0,
			deferred: 0,
		});
		await expectCleanLedger();
	});

	test("money paid beyond the amount due sits in refunds payable until it is refunded", async () => {
		const seeded = await seedInvoice(1_000_000);
		const intent = await pay(seeded, 1_500_000);

		expect(await balances()).toMatchObject({
			receivable: 0,
			revenue: 1_000_000,
			refundsPayable: 500_000,
		});
		await expectCleanLedger();

		const [automatic] = await kit.internalAdapter.findRefundsByPaymentIntent(
			intent.id,
		);
		expect(automatic?.amount).toBe(500_000);
		await settle(automatic!);

		expect(await balances()).toMatchObject({
			revenue: 1_000_000,
			refundsPayable: 0,
		});
		await expectCleanLedger();
	});

	test("a credit note that reduces the amount due reverses the receivable and the revenue it covered", async () => {
		const seeded = await seedInvoice(3_000_000);

		await createCreditNote(
			kit.internalAdapter,
			kit.adapter,
			{
				invoice_id: seeded.invoice.id,
				amount: 1_000_000,
				outcome: CreditNoteOutcome.REDUCE_AMOUNT_DUE,
			},
			{
				apiVersion: "2026-11-26",
				audit: { actor_type: AuditActor.SYSTEM },
			},
		);

		expect(await balances()).toMatchObject({
			receivable: 2_000_000,
			revenue: 2_000_000,
		});
		await expectCleanLedger();
	});

	test("a taxed invoice carries the amount before VAT as its receivable and books VAT when paid", async () => {
		const seeded = await seedInvoice(1_000_000, undefined, 160_000);

		expect(await balances()).toMatchObject({
			receivable: 1_000_000,
			revenue: 1_000_000,
		});

		const intent = await pay(seeded, 1_160_000);

		expect(await balances()).toMatchObject({
			receivable: 0,
			revenue: 1_000_000,
			vat: 160_000,
		});
		await expectCleanLedger();

		await refund(seeded, intent, 1_160_000);

		expect(await balances()).toMatchObject({
			receivable: 0,
			revenue: 0,
			vat: 0,
		});
		await expectCleanLedger();
	});
});
