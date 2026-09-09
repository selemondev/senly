import {
	Currency,
	EventsEnum,
	InvoiceStatus,
	PaymentIntentStatus,
	PaymentProviders,
} from "@senly/shared";
import { describe, expect, test } from "vitest";

import {
	confirmMatchedDarajaC2BPayment,
	ensureInvoicePaymentIntent,
} from "@/core/api/routes/providers/daraja-c2b";
import {
	buildC2BConfirmationFromPull,
	processC2BConfirmation,
} from "@/core/providers/daraja/process";
import type { ParsedPullTransaction } from "@/core/providers/daraja/types";

const callback = {
	transaction_type: "Pay Bill",
	transaction_id: "C2B_TX_001",
	transaction_time: "20260515120000",
	transaction_at: 1_768_493_600,
	transaction_amount: 1500,
	business_short_code: "123456",
	bill_ref_number: "INV-001",
	invoice_number: "INV-001",
	org_account_balance: "10000",
	third_party_transaction_id: undefined,
	msisdn: "254700000000",
	normalized_msisdn: "254700000000",
	msisdn_is_masked: false,
	first_name: "Ada",
	middle_name: undefined,
	last_name: "Lovelace",
};

class FakeAdapter {
	async transaction<T>(fn: (trx: this) => Promise<T>) {
		return fn(this);
	}
}

class FakeInternalAdapter {
	invoices = new Map<string, any>();
	paymentIntents = new Map<string, any>();
	receipts = new Map<string, any>();
	transactions = new Map<string, any>();
	events = new Map<string, any>();

	paymentIntentSeq = 0;
	receiptSeq = 0;
	transactionSeq = 0;
	eventSeq = 0;

	constructor() {
		this.invoices.set("inv_1", {
			id: "inv_1",
			number: "INV-001",
			customer_id: "cus_1",
			status: InvoiceStatus.OPEN,
			amount_due: 1500,
			amount_paid: 0,
			total: 1500,
			currency: Currency.KES,
			description: "Invoice payment",
			subscription_id: null,
			payment_intent_id: null,
			payment_method_id: null,
			customer_phone: "254700000000",
		});
	}

	async findInvoiceById(id: string) {
		return this.invoices.get(id) ?? null;
	}

	async findInvoiceByNumber(number: string) {
		for (const invoice of this.invoices.values()) {
			if (invoice.number === number) return invoice;
		}
		return null;
	}

	async updateInvoice(id: string, data: Record<string, unknown>) {
		const invoice = this.invoices.get(id);
		if (!invoice) throw new Error(`Invoice ${id} not found`);
		const updated = { ...invoice, ...data };
		this.invoices.set(id, updated);
		return updated;
	}

	async payInvoiceIfCurrent(
		id: string,
		currentStatuses: InvoiceStatus[],
		data?: { paid_at?: number; payment_method_id?: string },
	) {
		const invoice = this.invoices.get(id);
		if (!invoice) throw new Error(`Invoice ${id} not found`);
		if (!currentStatuses.includes(invoice.status)) return null;

		const updated = {
			...invoice,
			status: InvoiceStatus.PAID,
			amount_paid: invoice.total,
			amount_due: 0,
			paid_at: data?.paid_at ?? callback.transaction_at,
			payment_method_id: data?.payment_method_id ?? invoice.payment_method_id,
		};
		this.invoices.set(id, updated);
		return updated;
	}

	async createPaymentIntent(input: Record<string, unknown>) {
		const id = `pi_${++this.paymentIntentSeq}`;
		const paymentIntent = {
			id,
			status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
			provider_transaction_id: null,
			provider_metadata: null,
			completed_at: null,
			canceled_at: null,
			...input,
		};
		this.paymentIntents.set(id, paymentIntent);
		return paymentIntent;
	}

	async findPaymentIntentById(id: string) {
		return this.paymentIntents.get(id) ?? null;
	}

	async updatePaymentIntent(id: string, data: Record<string, unknown>) {
		const paymentIntent = this.paymentIntents.get(id);
		if (!paymentIntent) throw new Error(`Payment intent ${id} not found`);
		const updated = { ...paymentIntent, ...data };
		this.paymentIntents.set(id, updated);
		return updated;
	}

	async updatePaymentIntentStatusIfCurrent(
		id: string,
		currentStatuses: PaymentIntentStatus[],
		data: Record<string, unknown>,
	) {
		const paymentIntent = this.paymentIntents.get(id);
		if (!paymentIntent) throw new Error(`Payment intent ${id} not found`);
		if (!currentStatuses.includes(paymentIntent.status)) return null;
		const updated = { ...paymentIntent, ...data };
		this.paymentIntents.set(id, updated);
		return updated;
	}

	async findPaymentReceiptByProviderTransactionId(
		provider: string,
		providerTransactionId: string,
	) {
		return (
			[...this.receipts.values()].find(
				(receipt) =>
					receipt.provider === provider &&
					receipt.provider_transaction_id === providerTransactionId,
			) ?? null
		);
	}

	async createPaymentReceipt(input: Record<string, unknown>) {
		const existing = await this.findPaymentReceiptByProviderTransactionId(
			input.provider as string,
			input.provider_transaction_id as string,
		);
		if (existing) {
			const error = new Error("duplicate key value violates unique constraint");
			(error as Error & { code: string }).code = "23505";
			throw error;
		}

		const receipt = { id: `pr_${++this.receiptSeq}`, ...input };
		this.receipts.set(receipt.id, receipt);
		return receipt;
	}

	async updatePaymentReceipt(id: string, data: Record<string, unknown>) {
		const receipt = this.receipts.get(id);
		if (!receipt) throw new Error(`Payment receipt ${id} not found`);
		const updated = { ...receipt, ...data };
		this.receipts.set(id, updated);
		return updated;
	}

	async findTransactionByProviderReference(reference: string) {
		return (
			[...this.transactions.values()].find(
				(transaction) => transaction.provider_reference === reference,
			) ?? null
		);
	}

	async createTransaction(input: Record<string, unknown>) {
		const existing = await this.findTransactionByProviderReference(
			input.provider_reference as string,
		);
		if (existing) {
			const error = new Error("duplicate key value violates unique constraint");
			(error as Error & { code: string }).code = "23505";
			throw error;
		}

		const transaction = { id: `txn_${++this.transactionSeq}`, ...input };
		this.transactions.set(transaction.id, transaction);
		return transaction;
	}

	async findEventByIdempotencyKey(key: string) {
		return this.events.get(key) ?? null;
	}

	async createEvent(input: Record<string, unknown>) {
		const key = input.idempotency_key as string;
		if (this.events.has(key)) {
			const error = new Error("duplicate key value violates unique constraint");
			(error as Error & { code: string }).code = "23505";
			throw error;
		}

		const event = { id: `evt_${++this.eventSeq}`, ...input };
		this.events.set(key, event);
		return event;
	}
}

const createContext = (internalAdapter = new FakeInternalAdapter()) =>
	({
		body: { raw: true },
		context: {
			adapter: new FakeAdapter(),
			internalAdapter,
			version: "2026-08-27",
			requestId: "req_1",
		},
	}) as any;

const matchedResult = (overrides: Record<string, unknown> = {}) =>
	({
		received: true,
		callback: { ...callback, ...overrides },
		handled: false,
		matched: true,
		duplicate: false,
		invoice_id: "inv_1",
		payment_intent_id: undefined,
		transaction_record_id: undefined,
	}) as any;

describe("Daraja C2B confirmation consistency", () => {
	test("matched confirmation creates linked receipt, payment intent, transaction, invoice, and events", async () => {
		const internalAdapter = new FakeInternalAdapter();
		const ctx = createContext(internalAdapter);

		await confirmMatchedDarajaC2BPayment(ctx, matchedResult(), "254700000000");

		const receipt = [...internalAdapter.receipts.values()][0];
		const paymentIntent = [...internalAdapter.paymentIntents.values()][0];
		const transaction = [...internalAdapter.transactions.values()][0];
		const invoice = internalAdapter.invoices.get("inv_1");

		expect(receipt.matched_invoice_id).toBe("inv_1");
		expect(receipt.payment_intent_id).toBe(paymentIntent.id);
		expect(receipt.transaction_record_id).toBe(transaction.id);
		expect(paymentIntent.status).toBe(PaymentIntentStatus.SUCCEEDED);
		expect(transaction.provider_reference).toBe(callback.transaction_id);
		expect(invoice.status).toBe(InvoiceStatus.PAID);
		expect(
			[...internalAdapter.events.values()].map((event) => event.type),
		).toEqual(
			expect.arrayContaining([
				EventsEnum.PAYMENT_INTENT_CREATED,
				EventsEnum.PAYMENT_INTENT_UPDATED,
				EventsEnum.TRANSACTION_CREATED,
				EventsEnum.INVOICE_PAID,
			]),
		);
	});

	test("duplicate confirmation does not duplicate durable records or events", async () => {
		const internalAdapter = new FakeInternalAdapter();
		const ctx = createContext(internalAdapter);

		await confirmMatchedDarajaC2BPayment(ctx, matchedResult(), "254700000000");
		await confirmMatchedDarajaC2BPayment(ctx, matchedResult(), "254700000000");

		expect(internalAdapter.receipts.size).toBe(1);
		expect(internalAdapter.transactions.size).toBe(1);
		expect(internalAdapter.paymentIntents.size).toBe(1);
		expect(
			[...internalAdapter.events.values()].filter(
				(event) => event.type === EventsEnum.TRANSACTION_CREATED,
			),
		).toHaveLength(1);
		expect(
			[...internalAdapter.events.values()].filter(
				(event) => event.type === EventsEnum.INVOICE_PAID,
			),
		).toHaveLength(1);
	});

	test("repairs an existing receipt by linking the transaction", async () => {
		const internalAdapter = new FakeInternalAdapter();
		const ctx = createContext(internalAdapter);

		await internalAdapter.createPaymentReceipt({
			provider: PaymentProviders.DARAJA,
			provider_transaction_id: callback.transaction_id,
			payment_reference: callback.bill_ref_number,
			amount: callback.transaction_amount,
			provider_transaction_time: callback.transaction_time,
			provider_recorded_at: callback.transaction_at,
			receiver_account_id: callback.business_short_code,
			payer_phone_number: callback.msisdn,
			payer_phone_number_is_masked: false,
			matched_invoice_id: "inv_1",
			raw_payload: {},
		});

		await confirmMatchedDarajaC2BPayment(ctx, matchedResult(), "254700000000");

		const receipt = [...internalAdapter.receipts.values()][0];
		const transaction = [...internalAdapter.transactions.values()][0];

		expect(receipt.transaction_record_id).toBe(transaction.id);
		expect(receipt.payment_intent_id).toBe(
			[...internalAdapter.paymentIntents.values()][0].id,
		);
	});

	test("repairs missing durable events when state already exists", async () => {
		const internalAdapter = new FakeInternalAdapter();
		const ctx = createContext(internalAdapter);
		const invoice = internalAdapter.invoices.get("inv_1");
		const paymentIntent = await internalAdapter.createPaymentIntent({
			amount: 1500,
			currency: Currency.KES,
			phone_number: "254700000000",
			customer_id: "cus_1",
			provider: PaymentProviders.DARAJA,
			description: "Invoice payment",
			invoice_id: "inv_1",
		});
		Object.assign(paymentIntent, {
			status: PaymentIntentStatus.SUCCEEDED,
			provider_transaction_id: callback.transaction_id,
		});
		Object.assign(invoice, {
			payment_intent_id: paymentIntent.id,
			status: InvoiceStatus.PAID,
			amount_paid: 1500,
			amount_due: 0,
		});

		await internalAdapter.createPaymentReceipt({
			provider: PaymentProviders.DARAJA,
			provider_transaction_id: callback.transaction_id,
			payment_reference: callback.bill_ref_number,
			amount: callback.transaction_amount,
			provider_transaction_time: callback.transaction_time,
			provider_recorded_at: callback.transaction_at,
			receiver_account_id: callback.business_short_code,
			payer_phone_number: callback.msisdn,
			payer_phone_number_is_masked: false,
			matched_invoice_id: "inv_1",
			payment_intent_id: paymentIntent.id,
			raw_payload: {},
		});
		await internalAdapter.createTransaction({
			customer_id: "cus_1",
			payment_intent_id: paymentIntent.id,
			amount: callback.transaction_amount,
			type: "PAYMENT",
			status: "COMPLETED",
			payment_provider: PaymentProviders.DARAJA,
			provider_reference: callback.transaction_id,
			provider_metadata: {},
		});

		await confirmMatchedDarajaC2BPayment(
			ctx,
			matchedResult({ transaction_id: callback.transaction_id }),
			"254700000000",
		);

		expect(internalAdapter.transactions.size).toBe(1);
		expect(
			[...internalAdapter.events.values()].map((event) => event.type),
		).toEqual(
			expect.arrayContaining([
				EventsEnum.PAYMENT_INTENT_UPDATED,
				EventsEnum.TRANSACTION_CREATED,
				EventsEnum.INVOICE_PAID,
			]),
		);
	});

	test("draft-like invoice payment intent can be safely updated", async () => {
		const internalAdapter = new FakeInternalAdapter();
		const invoice = internalAdapter.invoices.get("inv_1");
		const paymentIntent = await internalAdapter.createPaymentIntent({
			amount: 100,
			currency: Currency.KES,
			phone_number: "254711111111",
			customer_id: "cus_1",
			provider: PaymentProviders.DARAJA,
			description: "Old",
			invoice_id: "inv_1",
		});
		invoice.payment_intent_id = paymentIntent.id;

		const ensured = await ensureInvoicePaymentIntent(
			internalAdapter as any,
			invoice,
			"254700000000",
		);

		expect(ensured.created).toBe(false);
		expect(ensured.updated).toBe(true);
		expect(ensured.paymentIntent.id).toBe(paymentIntent.id);
		expect(ensured.paymentIntent.amount).toBe(1500);
		expect(ensured.paymentIntent.phone_number).toBe("254700000000");
	});

	test("provider-started or failed invoice payment intent is not silently mutated", async () => {
		const internalAdapter = new FakeInternalAdapter();
		const invoice = internalAdapter.invoices.get("inv_1");
		const paymentIntent = await internalAdapter.createPaymentIntent({
			amount: 100,
			currency: Currency.KES,
			phone_number: "254711111111",
			customer_id: "cus_1",
			provider: PaymentProviders.DARAJA,
			description: "Old",
			invoice_id: "inv_1",
		});
		(paymentIntent as any).status = PaymentIntentStatus.PROCESSING;
		(paymentIntent as any).provider_transaction_id = "started";
		invoice.payment_intent_id = paymentIntent.id;

		const ensured = await ensureInvoicePaymentIntent(
			internalAdapter as any,
			invoice,
			"254700000000",
		);

		expect(ensured.created).toBe(true);
		expect(ensured.paymentIntent.id).not.toBe(paymentIntent.id);
		expect(internalAdapter.paymentIntents.get(paymentIntent.id).amount).toBe(
			100,
		);

		const failedAdapter = new FakeInternalAdapter();
		const failedInvoice = failedAdapter.invoices.get("inv_1");
		const failedIntent = await failedAdapter.createPaymentIntent({
			amount: 1500,
			currency: Currency.KES,
			phone_number: "254700000000",
			customer_id: "cus_1",
			provider: PaymentProviders.DARAJA,
			description: "Invoice payment",
			invoice_id: "inv_1",
		});
		(failedIntent as any).status = PaymentIntentStatus.FAILED;
		failedInvoice.payment_intent_id = failedIntent.id;

		const failedEnsured = await ensureInvoicePaymentIntent(
			failedAdapter as any,
			failedInvoice,
			"254700000000",
		);

		expect(failedEnsured.created).toBe(true);
		expect(failedEnsured.paymentIntent.id).not.toBe(failedIntent.id);
		expect(failedAdapter.paymentIntents.get(failedIntent.id).status).toBe(
			PaymentIntentStatus.FAILED,
		);
	});
});

/**
 * A concurrent confirmation that won the insert race between our `find` (which
 * returned no receipt) and our `INSERT` (which then collides with the unique
 * index). `createPaymentReceipt` persists the winner's row, then surfaces the
 * unique-constraint violation our INSERT would hit — exactly once.
 */
class RaceWinnerInternalAdapter extends FakeInternalAdapter {
	private receiptRaceArmed = true;

	async createPaymentReceipt(input: Record<string, unknown>) {
		if (this.receiptRaceArmed) {
			this.receiptRaceArmed = false;
			await super.createPaymentReceipt(input);
			const error = new Error("duplicate key value violates unique constraint");
			(error as Error & { code: string }).code = "23505";
			throw error;
		}
		return super.createPaymentReceipt(input);
	}
}

/** Surfaces a non-unique failure on the first receipt insert, every time. */
class NonUniqueFailureInternalAdapter extends FakeInternalAdapter {
	createPaymentReceipt(
		input: Record<string, unknown>,
	): ReturnType<FakeInternalAdapter["createPaymentReceipt"]> {
		void input;
		const error = new Error("connection reset");
		(error as Error & { code: string }).code = "ECONNRESET";
		return Promise.reject(error);
	}
}

describe("Daraja C2B confirmation under concurrency", () => {
	test("recovers from a lost insert race and converges to one consistent record set", async () => {
		const internalAdapter = new RaceWinnerInternalAdapter();
		const ctx = createContext(internalAdapter);

		await confirmMatchedDarajaC2BPayment(ctx, matchedResult(), "254700000000");

		// The unique constraint + retry-on-conflict collapse the race into exactly
		// one durable record of each kind — no double charge, no duplicate ledger.
		expect(internalAdapter.receipts.size).toBe(1);
		expect(internalAdapter.paymentIntents.size).toBe(1);
		expect(internalAdapter.transactions.size).toBe(1);

		const invoice = internalAdapter.invoices.get("inv_1");
		expect(invoice.status).toBe(InvoiceStatus.PAID);

		const paymentIntent = [...internalAdapter.paymentIntents.values()][0];
		expect(paymentIntent.status).toBe(PaymentIntentStatus.SUCCEEDED);

		const receipt = [...internalAdapter.receipts.values()][0];
		const transaction = [...internalAdapter.transactions.values()][0];
		expect(receipt.transaction_record_id).toBe(transaction.id);

		expect(
			[...internalAdapter.events.values()].filter(
				(event) => event.type === EventsEnum.INVOICE_PAID,
			),
		).toHaveLength(1);
		expect(
			[...internalAdapter.events.values()].filter(
				(event) => event.type === EventsEnum.TRANSACTION_CREATED,
			),
		).toHaveLength(1);
	});

	test("does not retry (or swallow) a non-unique-constraint failure", async () => {
		const internalAdapter = new NonUniqueFailureInternalAdapter();
		const ctx = createContext(internalAdapter);

		await expect(
			confirmMatchedDarajaC2BPayment(ctx, matchedResult(), "254700000000"),
		).rejects.toThrow(/connection reset/);

		// A transient, non-idempotency error must surface for normal retry/alerting,
		// never be misread as a duplicate and silently dropped.
		expect(internalAdapter.receipts.size).toBe(0);
		expect(internalAdapter.transactions.size).toBe(0);
	});
});

describe("Pull Transactions recovery convergence", () => {
	const pullRow: ParsedPullTransaction = {
		transaction_id: "C2B_TX_PULL",
		trx_date: "2026-05-15T12:00:00Z",
		transaction_at: Date.parse("2026-05-15T12:00:00Z"),
		msisdn: "254700000000",
		transaction_type: "c2b-pay-bill-debit",
		bill_ref_number: "INV-001",
		amount: 1500, // minor units == 15 shillings; invoice amount_due is 1500
	};

	test("a Pull-recovered capture and its delayed live callback converge to exactly one posting", async () => {
		const internalAdapter = new FakeInternalAdapter();
		const ctx = createContext(internalAdapter);

		// 1) Recovered from the 48h Pull sweep (a callback Safaricom discarded).
		// The pulled row maps to the same C2B body a live callback carries, and
		// matches the open invoice for the exact amount (15 shillings -> 1500).
		const pullBody = buildC2BConfirmationFromPull(pullRow, {
			shortCode: "123456",
		});
		const recovered = await processC2BConfirmation(ctx.context, pullBody);
		expect(recovered.matched).toBe(true);
		expect(recovered.duplicate).toBe(false);
		expect(recovered.callback.transaction_id).toBe("C2B_TX_PULL");
		expect(recovered.callback.transaction_amount).toBe(1500);

		// Settlement persists the receipt keyed by TransID, exactly as the live
		// confirmation route does.
		await internalAdapter.createPaymentReceipt({
			provider: PaymentProviders.DARAJA,
			provider_transaction_id: recovered.callback.transaction_id,
			matched_invoice_id: recovered.invoice_id,
		});
		expect(internalAdapter.receipts.size).toBe(1);

		// 2) The live callback for the SAME transaction finally arrives — the
		// TransID dedup collapses it to the existing receipt: exactly one posting.
		const delayed = await processC2BConfirmation(ctx.context, { ...pullBody });
		expect(delayed.duplicate).toBe(true);
		expect(internalAdapter.receipts.size).toBe(1);
	});
});
