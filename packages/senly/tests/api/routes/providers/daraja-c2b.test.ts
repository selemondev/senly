import {
	Currency,
	EventsEnum,
	InvoiceStatus,
	PaymentIntentStatus,
} from "@senly/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
	confirmMatchedDarajaC2BPayment,
	ensureInvoicePaymentIntent,
	recordUnverifiedC2BConfirmation,
	recoverPulledC2BTransaction,
	settleC2BConfirmationBody,
} from "@/core/api/routes/providers/daraja-c2b";
import { maskPhoneNumber } from "@/core/payments/progress-events";
import {
	buildC2BConfirmationFromPull,
	parseC2BCallback,
	processC2BConfirmation,
	processC2BValidation,
} from "@/core/providers/daraja/process";
import {
	c2bVerificationMarker,
	isC2BConflictRecorded,
	isConflictingC2BReceipt,
	markC2BReceiptConflicting,
	recordC2BConfirmationBinding,
	recordC2BValidationBinding,
} from "@/core/providers/daraja/status-query";
import type { ParsedPullTransaction } from "@/core/providers/daraja/types";
import type { InternalAdapter } from "@/core/types/context";
import type { RedisClient } from "@/core/types/redis";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import { type Fake, partialFake } from "@/test-support/partial-fake";
import { confirmedBy } from "@/test-support/settle-check";

type FakeValue =
	| string
	| number
	| boolean
	| null
	| undefined
	| readonly FakeValue[]
	| { readonly [key: string]: FakeValue };
type FakeRecord = Record<string, FakeValue>;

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
	async findOne() {
		return { id: "cus_1", deleted: false };
	}

	async findMany() {
		return [];
	}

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

	async lockPaymentReceiptByProviderTransactionId(
		provider: string,
		network: string,
		providerTransactionId: string,
	) {
		return this.findPaymentReceiptByProviderTransactionId(
			provider,
			network,
			providerTransactionId,
		);
	}

	async updatePaymentReceiptUnderLock(
		id: string,
		change: (current: any) => FakeRecord | null,
	) {
		const current = this.receipts.get(id);
		if (!current) return null;
		const data = change(current);
		if (!data) return null;
		const updated = { ...current, ...data };
		this.receipts.set(id, updated);
		return updated;
	}

	async lockInvoiceWithOwners() {}

	async findInvoiceById(id: string) {
		return this.invoices.get(id) ?? null;
	}

	async findInvoiceByNumber(number: string) {
		for (const invoice of this.invoices.values()) {
			if (invoice.number === number) return invoice;
		}
		return null;
	}

	async findCustomerByAccountReference() {
		return null;
	}

	async findCustomerById() {
		return null;
	}

	async findPaymentAttempt() {
		return null;
	}

	async findPaymentAttemptByProviderReference() {
		return null;
	}

	async findHeldPaymentAttemptMatchKey() {
		return null;
	}

	async findPaymentIntentByProviderTransactionId() {
		return null;
	}

	async updateInvoice(id: string, data: FakeRecord) {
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
		return { invoice: updated, unapplied: 0 };
	}

	async createPaymentIntent(input: FakeRecord) {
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

	async findPaymentIntentPayer(id: string) {
		const intent = this.paymentIntents.get(id);
		if (!intent) return null;
		return {
			phone_number: intent.phone_number ?? null,
			provider: intent.provider ?? null,
		};
	}

	async findLatestPaymentAttempts(ids: string[]) {
		const map = new Map<string, any>();
		for (const id of ids) {
			const intent = this.paymentIntents.get(id);
			if (
				intent &&
				(intent.provider_transaction_id ||
					intent.provider_metadata ||
					intent.last_error)
			) {
				map.set(id, {
					id: `pat_${id}`,
					payment_intent_id: id,
					provider: intent.provider ?? "DARAJA",
					network: "mpesa",
					flow: "PUSH_PROMPT",
					status:
						intent.status === PaymentIntentStatus.SUCCEEDED
							? "SUCCEEDED"
							: "STARTED",
					provider_reference: intent.provider_transaction_id ?? null,
					payer_type: intent.phone_number ? "phone" : null,
					payer_identifier: intent.phone_number ?? null,
					last_error: intent.last_error ?? null,
					raw: intent.provider_metadata ?? {},
				});
			}
		}
		return map;
	}

	async updatePaymentIntent(id: string, data: FakeRecord) {
		const paymentIntent = this.paymentIntents.get(id);
		if (!paymentIntent) throw new Error(`Payment intent ${id} not found`);
		const updated = { ...paymentIntent, ...data };
		this.paymentIntents.set(id, updated);
		return updated;
	}

	async updatePaymentIntentStatusIfCurrent(
		id: string,
		currentStatuses: PaymentIntentStatus[],
		data: FakeRecord,
	) {
		const paymentIntent = this.paymentIntents.get(id);
		if (!paymentIntent) throw new Error(`Payment intent ${id} not found`);
		if (!currentStatuses.includes(paymentIntent.status)) return null;
		const updated = { ...paymentIntent, ...data };
		this.paymentIntents.set(id, updated);
		return updated;
	}

	async findRefundByIdempotencyKey() {
		return null;
	}

	async findPaymentReceiptByProviderTransactionId(
		provider: string,
		network: string,
		providerTransactionId: string,
	) {
		return (
			[...this.receipts.values()].find(
				(receipt) =>
					receipt.provider === provider &&
					receipt.network === network &&
					receipt.provider_transaction_id === providerTransactionId,
			) ?? null
		);
	}

	async createPaymentReceipt(input: FakeRecord) {
		const existing = await this.findPaymentReceiptByProviderTransactionId(
			String(input.provider),
			String(input.network),
			String(input.provider_transaction_id),
		);
		if (existing) {
			throw Object.assign(
				new Error("duplicate key value violates unique constraint"),
				{ code: "23505" },
			);
		}

		const receipt = { id: `pr_${++this.receiptSeq}`, ...input };
		this.receipts.set(receipt.id, receipt);
		return receipt;
	}

	async updatePaymentReceipt(id: string, data: FakeRecord) {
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

	async createTransaction(input: FakeRecord) {
		const existing = await this.findTransactionByProviderReference(
			String(input.provider_reference),
		);
		if (existing) {
			throw Object.assign(
				new Error("duplicate key value violates unique constraint"),
				{ code: "23505" },
			);
		}

		const transaction = { id: `txn_${++this.transactionSeq}`, ...input };
		this.transactions.set(transaction.id, transaction);
		return transaction;
	}

	async findEventByIdempotencyKey(key: string) {
		return this.events.get(key) ?? null;
	}

	async createAuditLog() {}

	async createEvent(input: FakeRecord) {
		const key = String(input.idempotency_key);
		if (this.events.has(key)) {
			throw Object.assign(
				new Error("duplicate key value violates unique constraint"),
				{ code: "23505" },
			);
		}

		const event = { id: `evt_${++this.eventSeq}`, ...input };
		this.events.set(key, event);
		return event;
	}
}

const asInternalAdapter = (adapter: FakeInternalAdapter): InternalAdapter => {
	// SAFETY: FakeInternalAdapter implements every InternalAdapter method exercised by these C2B tests.
	return adapter as never;
};

const createContext = (internalAdapter = new FakeInternalAdapter()) => {
	// SAFETY: test endpoint context supplies only the members read by C2B settlement handlers.
	return {
		body: { raw: true },
		context: {
			adapter: new FakeAdapter(),
			internalAdapter,
			version: "2026-11-26",
			secret: "c2b-test-instance-secret",
			requestId: "req_1",
			options: { redis: { get: async () => null } },
			logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
		},
	} as any;
};

const matchedResult = (overrides: Partial<typeof callback> = {}) => {
	// SAFETY: fixture supplies the C2BProcessResult fields read by confirmMatchedDarajaC2BPayment.
	return {
		received: true,
		callback: { ...callback, ...overrides },
		handled: false,
		matched: true,
		duplicate: false,
		invoice_id: "inv_1",
		payment_intent_id: undefined,
		transaction_record_id: undefined,
	} as any;
};

describe("Daraja C2B confirmation consistency", () => {
	test("repairs missing durable events when state already exists", async () => {
		const internalAdapter = new FakeInternalAdapter();
		const ctx = createContext(internalAdapter);
		const invoice = internalAdapter.invoices.get("inv_1");
		const paymentIntent = await internalAdapter.createPaymentIntent({
			amount: 1500,
			currency: Currency.KES,
			phone_number: "254700000000",
			customer_id: "cus_1",
			provider: "DARAJA",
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
			provider: "DARAJA",
			network: "mpesa",
			provider_transaction_id: callback.transaction_id,
			payment_reference: callback.bill_ref_number,
			amount: callback.transaction_amount,
			provider_transaction_time: callback.transaction_time,
			occurred_at: callback.transaction_at,
			account: callback.business_short_code,
			payer_phone_number: callback.msisdn,
			payer_is_masked: false,
			matched_invoice_id: "inv_1",
			payment_intent_id: paymentIntent.id,
			raw: {},
		});
		await internalAdapter.createTransaction({
			customer_id: "cus_1",
			payment_intent_id: paymentIntent.id,
			amount: callback.transaction_amount,
			type: "PAYMENT",
			status: "COMPLETED",
			provider: "DARAJA",
			provider_reference: callback.transaction_id,
			provider_metadata: {},
		});

		await confirmMatchedDarajaC2BPayment(
			ctx,
			matchedResult({ transaction_id: callback.transaction_id }),
			"254700000000",
			confirmedBy("transaction_status"),
		);

		expect(internalAdapter.transactions.size).toBe(1);
		expect(
			[...internalAdapter.events.values()].map((event) => event.type),
		).toEqual(
			expect.arrayContaining([
				EventsEnum.PAYMENT_INTENT_SUCCEEDED,
				EventsEnum.TRANSACTION_CREATED,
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
			provider: "DARAJA",
			description: "Old",
			invoice_id: "inv_1",
		});
		invoice.payment_intent_id = paymentIntent.id;

		const ensured = await ensureInvoicePaymentIntent(
			asInternalAdapter(internalAdapter),
			invoice,
			"254700000000",
			1500,
		);

		expect(ensured.created).toBe(false);
		expect(ensured.updated).toBe(true);
		expect(ensured.paymentIntent.id).toBe(paymentIntent.id);
		expect(ensured.paymentIntent.amount).toBe(1500);
		expect(
			(await internalAdapter.findPaymentIntentPayer(ensured.paymentIntent.id))
				?.phone_number,
		).toBe("+254700000000");
	});

	test("an open intent stored as 2547… is left alone when the payer's +2547… is the same number", async () => {
		const internalAdapter = new FakeInternalAdapter();
		const invoice = internalAdapter.invoices.get("inv_1");
		const paymentIntent = await internalAdapter.createPaymentIntent({
			amount: 1500,
			currency: Currency.KES,
			phone_number: "254700000000",
			customer_id: "cus_1",
			provider: "DARAJA",
			description: "Invoice payment",
			invoice_id: "inv_1",
		});
		invoice.payment_intent_id = paymentIntent.id;

		const ensured = await ensureInvoicePaymentIntent(
			asInternalAdapter(internalAdapter),
			invoice,
			"+254700000000",
			1500,
		);

		expect(ensured.updated).toBe(false);
		expect(
			(await internalAdapter.findPaymentIntentPayer(ensured.paymentIntent.id))
				?.phone_number,
		).toBe("254700000000");
	});

	test("provider-started or failed invoice payment intent is not silently mutated", async () => {
		const internalAdapter = new FakeInternalAdapter();
		const invoice = internalAdapter.invoices.get("inv_1");
		const paymentIntent = await internalAdapter.createPaymentIntent({
			amount: 100,
			currency: Currency.KES,
			phone_number: "254711111111",
			customer_id: "cus_1",
			provider: "DARAJA",
			description: "Old",
			invoice_id: "inv_1",
		});
		Object.assign(paymentIntent, {
			status: PaymentIntentStatus.PROCESSING,
			provider_transaction_id: "started",
		});
		invoice.payment_intent_id = paymentIntent.id;

		const ensured = await ensureInvoicePaymentIntent(
			asInternalAdapter(internalAdapter),
			invoice,
			"254700000000",
			1500,
		);

		expect(ensured.created).toBe(true);
		expect(ensured.paymentIntent.id).not.toBe(paymentIntent.id);
		expect(ensured.canceledPaymentIntent?.id).toBe(paymentIntent.id);
		const started = internalAdapter.paymentIntents.get(paymentIntent.id);
		expect(started.amount).toBe(100);
		expect(started.provider_transaction_id).toBe("started");
		expect(started.status).toBe(PaymentIntentStatus.CANCELED);

		const failedAdapter = new FakeInternalAdapter();
		const failedInvoice = failedAdapter.invoices.get("inv_1");
		const failedIntent = await failedAdapter.createPaymentIntent({
			amount: 1500,
			currency: Currency.KES,
			phone_number: "254700000000",
			customer_id: "cus_1",
			provider: "DARAJA",
			description: "Invoice payment",
			invoice_id: "inv_1",
		});
		Object.assign(failedIntent, { status: PaymentIntentStatus.FAILED });
		failedInvoice.payment_intent_id = failedIntent.id;

		const failedEnsured = await ensureInvoicePaymentIntent(
			asInternalAdapter(failedAdapter),
			failedInvoice,
			"254700000000",
			1500,
		);

		expect(failedEnsured.created).toBe(true);
		expect(failedEnsured.paymentIntent.id).not.toBe(failedIntent.id);
		expect(failedAdapter.paymentIntents.get(failedIntent.id).status).toBe(
			PaymentIntentStatus.FAILED,
		);
	});
});

class NonUniqueFailureInternalAdapter extends FakeInternalAdapter {
	createPaymentReceipt(
		input: FakeRecord,
	): ReturnType<FakeInternalAdapter["createPaymentReceipt"]> {
		void input;
		return Promise.reject(
			Object.assign(new Error("connection reset"), { code: "ECONNRESET" }),
		);
	}
}

describe("Daraja C2B confirmation under concurrency", () => {
	test("does not retry (or swallow) a non-unique-constraint failure", async () => {
		const internalAdapter = new NonUniqueFailureInternalAdapter();
		const ctx = createContext(internalAdapter);

		await expect(
			confirmMatchedDarajaC2BPayment(
				ctx,
				matchedResult(),
				"254700000000",
				confirmedBy("transaction_status"),
			),
		).rejects.toThrow(/connection reset/);

		expect(internalAdapter.receipts.size).toBe(0);
		expect(internalAdapter.transactions.size).toBe(0);
	});
});

describe("Pull Transactions recovery convergence", () => {
	beforeEach(() => {
		stubDarajaCollectEnv("123456");
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	const pullRow: ParsedPullTransaction = {
		transaction_id: "C2B_TX_PULL",
		trx_date: "2026-05-15T12:00:00Z",
		transaction_at: Date.parse("2026-05-15T12:00:00Z"),
		msisdn: "254700000000",
		transaction_type: "c2b-pay-bill-debit",
		bill_ref_number: "INV-001",
		amount: 1500,
	};

	test("a Pull-recovered capture and its delayed live callback converge to exactly one posting", async () => {
		const internalAdapter = new FakeInternalAdapter();
		const ctx = createContext(internalAdapter);

		const pullBody = buildC2BConfirmationFromPull(pullRow, {
			shortCode: "123456",
		});
		const recovered = await processC2BConfirmation(ctx.context, pullBody);
		expect(recovered.matched).toBe(true);
		expect(recovered.duplicate).toBe(false);
		expect(recovered.callback.transaction_id).toBe("C2B_TX_PULL");
		expect(recovered.callback.transaction_amount).toBe(1500);

		await internalAdapter.createPaymentReceipt({
			provider: "DARAJA",
			network: "mpesa",
			provider_transaction_id: recovered.callback.transaction_id,
			matched_invoice_id: recovered.invoice_id,
			raw: {},
		});
		expect(internalAdapter.receipts.size).toBe(1);

		const delayed = await processC2BConfirmation(ctx.context, { ...pullBody });
		expect(delayed.duplicate).toBe(true);
		expect(internalAdapter.receipts.size).toBe(1);
	});
});

describe("Daraja C2B confirmation trust", () => {
	const pullRow: ParsedPullTransaction = {
		transaction_id: "C2B_TX_LIVE",
		trx_date: "2026-05-15T12:00:00Z",
		transaction_at: Date.parse("2026-05-15T12:00:00Z"),
		msisdn: "254700000000",
		transaction_type: "c2b-pay-bill-debit",
		bill_ref_number: "INV-001",
		amount: 1500,
	};

	beforeEach(() => {
		stubDarajaCollectEnv("123456");
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	test("refuses a confirmation for another shortcode before any lookup", async () => {
		const internalAdapter = new FakeInternalAdapter();
		const lookup = vi.spyOn(internalAdapter, "findInvoiceByNumber");

		const result = await processC2BConfirmation(
			partialFake<Parameters<typeof processC2BConfirmation>[0]>({
				internalAdapter: asInternalAdapter(internalAdapter),
			}),
			buildC2BConfirmationFromPull(pullRow, { shortCode: "654321" }),
		);

		expect(result.rejection).toBe("short_code_mismatch");
		expect(result.matched).toBe(false);
		expect(result.invoice_id).toBeUndefined();
		expect(lookup).not.toHaveBeenCalled();
	});

	test("holds a confirmation that must be verified without matching its invoice", async () => {
		const internalAdapter = new FakeInternalAdapter();
		const lookup = vi.spyOn(internalAdapter, "findInvoiceByNumber");

		const result = await processC2BConfirmation(
			partialFake<Parameters<typeof processC2BConfirmation>[0]>({
				internalAdapter: asInternalAdapter(internalAdapter),
			}),
			buildC2BConfirmationFromPull(pullRow, { shortCode: "123456" }),
			{ holdForVerification: true },
		);

		expect(result.pending_verification).toBe(true);
		expect(result.matched).toBe(false);
		expect(result.invoice_id).toBeUndefined();
		expect(lookup).not.toHaveBeenCalled();
	});
});

const C2B_BODY = {
	TransactionType: "Pay Bill",
	TransID: "C2B_TX_CONFLICT",
	TransTime: "20260515120000",
	TransAmount: "15",
	BusinessShortCode: "123456",
	BillRefNumber: "INV-001",
	InvoiceNumber: "",
	OrgAccountBalance: "",
	ThirdPartyTransID: "",
	MSISDN: "254700000000",
	FirstName: "Ada",
	MiddleName: "",
	LastName: "Lovelace",
};

const FIRST_BINDING = {
	bill_ref_number: "INV-001",
	transaction_amount: 1500,
	msisdn: "254700000000",
};

const SECOND_BINDING = {
	bill_ref_number: "INV-002",
	transaction_amount: 1500,
	msisdn: "254711111111",
};

const memoryRedis = (
	options: { withoutSetIfAbsent?: boolean } = {},
): RedisClient => {
	const values = new Map<string, unknown>();
	const redis: Fake<RedisClient> = {
		async get(key) {
			return values.get(key) ?? null;
		},
		async set(key, value) {
			values.set(key, value);
		},
	};
	if (!options.withoutSetIfAbsent) {
		redis.setIfAbsent = async (key, value) => {
			if (values.has(key)) return false;
			values.set(key, value);
			return true;
		};
	}
	return partialFake<RedisClient>(redis);
};

const conflictingReceipt = (
	overrides: FakeRecord = {},
	confirmations = [FIRST_BINDING, SECOND_BINDING],
) => ({
	provider: "DARAJA",
	network: "mpesa",
	provider_transaction_id: C2B_BODY.TransID,
	matched_invoice_id: null,
	payment_intent_id: null,
	raw: {
		callback: FIRST_BINDING,
		verification: c2bVerificationMarker(
			"conflicting_confirmations",
			confirmations,
		),
	},
	...overrides,
});

describe("Daraja C2B conflicting confirmations", () => {
	beforeEach(() => {
		stubDarajaCollectEnv("123456");
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	test("a matched confirmation for a conflicting receipt pays nothing and leaves the receipt untouched, with the Redis conflict key gone", async () => {
		const internalAdapter = new FakeInternalAdapter();
		const ctx = createContext(internalAdapter);
		await internalAdapter.createPaymentReceipt(conflictingReceipt());
		const before = structuredClone([...internalAdapter.receipts.values()]);

		const confirmation = await confirmMatchedDarajaC2BPayment(
			ctx,
			matchedResult({ transaction_id: C2B_BODY.TransID }),
			"254700000000",
			confirmedBy("transaction_status"),
		);

		expect(confirmation).toBeNull();
		expect(internalAdapter.invoices.get("inv_1")).toMatchObject({
			status: InvoiceStatus.OPEN,
			amount_due: 1500,
			amount_paid: 0,
		});
		expect(internalAdapter.paymentIntents.size).toBe(0);
		expect(internalAdapter.transactions.size).toBe(0);
		expect([...internalAdapter.receipts.values()]).toEqual(before);
	});

	test("a matched confirmation pays nothing while Redis records a conflict for its TransID", async () => {
		const internalAdapter = new FakeInternalAdapter();
		const ctx = createContext(internalAdapter);
		ctx.context.options.redis = { get: async () => true };

		const confirmation = await confirmMatchedDarajaC2BPayment(
			ctx,
			matchedResult({ transaction_id: C2B_BODY.TransID }),
			"254700000000",
			confirmedBy("transaction_status"),
		);

		expect(confirmation).toBeNull();
		expect(internalAdapter.invoices.get("inv_1")?.status).toBe(
			InvoiceStatus.OPEN,
		);
		expect(internalAdapter.receipts.size).toBe(0);
		expect(internalAdapter.transactions.size).toBe(0);
	});

	test("Pull recovery of a conflicting TransID reports a duplicate, logs an error and pays nothing", async () => {
		const internalAdapter = new FakeInternalAdapter();
		const ctx = createContext(internalAdapter);
		const error = vi.fn();
		ctx.context.logger = { error, warn: vi.fn(), info: vi.fn() };
		await internalAdapter.createPaymentReceipt(conflictingReceipt());
		const before = structuredClone([...internalAdapter.receipts.values()]);

		const outcome = await recoverPulledC2BTransaction(ctx, {
			transaction_id: C2B_BODY.TransID,
			trx_date: "2026-05-15T12:00:00Z",
			transaction_at: Date.parse("2026-05-15T12:00:00Z"),
			msisdn: "254700000000",
			transaction_type: "c2b-pay-bill-debit",
			bill_ref_number: "INV-001",
			amount: 1500,
		});

		expect(outcome).toBe("duplicate");
		expect(error).toHaveBeenCalledTimes(1);
		expect(error.mock.calls[0]?.[1]).toMatchObject({
			code: "DARAJA_C2B_CONFIRMATION_CONFLICT",
			transactionId: C2B_BODY.TransID,
		});
		expect(internalAdapter.invoices.get("inv_1")?.status).toBe(
			InvoiceStatus.OPEN,
		);
		expect(internalAdapter.transactions.size).toBe(0);
		expect([...internalAdapter.receipts.values()]).toEqual(before);
	});

	test("a settled confirmation body for a conflicting receipt returns duplicate", async () => {
		const internalAdapter = new FakeInternalAdapter();
		const ctx = createContext(internalAdapter);
		ctx.context.logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn() };
		await internalAdapter.createPaymentReceipt(conflictingReceipt());

		await expect(
			settleC2BConfirmationBody(
				ctx,
				C2B_BODY,
				confirmedBy("transaction_status"),
			),
		).resolves.toBe("duplicate");
		expect(internalAdapter.invoices.get("inv_1")?.status).toBe(
			InvoiceStatus.OPEN,
		);
	});

	test("the conflict marker keeps both confirmations with masked phone numbers and no raw number", async () => {
		const internalAdapter = new FakeInternalAdapter();
		const receipt = await internalAdapter.createPaymentReceipt({
			provider: "DARAJA",
			network: "mpesa",
			provider_transaction_id: C2B_BODY.TransID,
			matched_invoice_id: null,
			raw: { callback: FIRST_BINDING },
		});

		await markC2BReceiptConflicting(
			asInternalAdapter(internalAdapter),
			receipt.id,
			[FIRST_BINDING, SECOND_BINDING],
		);

		const { verification } = internalAdapter.receipts.get(receipt.id).raw;
		expect(verification).toEqual({
			status: "conflicting",
			code: "DARAJA_C2B_CONFIRMATION_CONFLICT",
			reason: "conflicting_confirmations",
			confirmations: [
				{
					bill_ref_number: "INV-001",
					transaction_amount: 1500,
					msisdn: maskPhoneNumber("254700000000"),
				},
				{
					bill_ref_number: "INV-002",
					transaction_amount: 1500,
					msisdn: maskPhoneNumber("254711111111"),
				},
			],
		});
		expect(JSON.stringify(verification)).not.toContain("254700000000");
		expect(JSON.stringify(verification)).not.toContain("254711111111");
	});

	test("the flag is set on a receipt that already paid an invoice and keeps its invoice link", async () => {
		const internalAdapter = new FakeInternalAdapter();
		const receipt = await internalAdapter.createPaymentReceipt({
			provider: "DARAJA",
			network: "mpesa",
			provider_transaction_id: C2B_BODY.TransID,
			matched_invoice_id: "inv_1",
			payment_intent_id: "pi_1",
			raw: { callback: FIRST_BINDING },
		});

		const locked = await markC2BReceiptConflicting(
			asInternalAdapter(internalAdapter),
			receipt.id,
			[FIRST_BINDING, SECOND_BINDING],
		);

		const stored = internalAdapter.receipts.get(receipt.id);
		expect(locked?.matched_invoice_id).toBe("inv_1");
		expect(isConflictingC2BReceipt(stored)).toBe(true);
		expect(stored).toMatchObject({
			matched_invoice_id: "inv_1",
			payment_intent_id: "pi_1",
		});
		expect(stored.raw.callback).toEqual(FIRST_BINDING);
	});

	test("a second conflict never replaces the evidence already stored", async () => {
		const internalAdapter = new FakeInternalAdapter();
		const receipt =
			await internalAdapter.createPaymentReceipt(conflictingReceipt());
		const before = structuredClone(
			internalAdapter.receipts.get(receipt.id).raw.verification,
		);

		await markC2BReceiptConflicting(
			asInternalAdapter(internalAdapter),
			receipt.id,
			[SECOND_BINDING, { ...FIRST_BINDING, bill_ref_number: "INV-009" }],
		);

		expect(internalAdapter.receipts.get(receipt.id).raw.verification).toEqual(
			before,
		);
	});

	test("a conflicting receipt stored without evidence takes the evidence once it arrives", async () => {
		const internalAdapter = new FakeInternalAdapter();
		const receipt = await internalAdapter.createPaymentReceipt(
			conflictingReceipt({}, []),
		);

		await markC2BReceiptConflicting(
			asInternalAdapter(internalAdapter),
			receipt.id,
			[FIRST_BINDING, SECOND_BINDING],
		);

		const { verification } = internalAdapter.receipts.get(receipt.id).raw;
		expect(verification.confirmations).toHaveLength(2);
	});

	test.each([
		"no_transaction_status_result",
		"contradicted_by_transaction_status",
		"verification_unavailable",
	] as const)(
		"relabelling a conflicting receipt as %s leaves conflicting_confirmations in place",
		async (reason) => {
			const internalAdapter = new FakeInternalAdapter();
			const ctx = createContext(internalAdapter);
			const receipt =
				await internalAdapter.createPaymentReceipt(conflictingReceipt());
			const before = structuredClone(
				internalAdapter.receipts.get(receipt.id).raw.verification,
			);

			const stored = await recordUnverifiedC2BConfirmation(
				ctx,
				C2B_BODY,
				reason,
			);

			expect(stored).toBe("duplicate");
			expect(internalAdapter.receipts.get(receipt.id).raw.verification).toEqual(
				before,
			);
		},
	);

	test("an unverified receipt relabelled as conflicting records both confirmations", async () => {
		const internalAdapter = new FakeInternalAdapter();
		const ctx = createContext(internalAdapter);
		const receipt = await internalAdapter.createPaymentReceipt({
			provider: "DARAJA",
			network: "mpesa",
			provider_transaction_id: C2B_BODY.TransID,
			matched_invoice_id: null,
			raw: {
				callback: FIRST_BINDING,
				verification: c2bVerificationMarker("verification_unavailable"),
			},
		});

		await recordUnverifiedC2BConfirmation(
			ctx,
			C2B_BODY,
			"conflicting_confirmations",
			[FIRST_BINDING, SECOND_BINDING],
		);

		const { verification } = internalAdapter.receipts.get(receipt.id).raw;
		expect(verification).toMatchObject({
			reason: "conflicting_confirmations",
			status: "conflicting",
		});
		expect(verification.confirmations).toHaveLength(2);
	});

	test("an unverified receipt that already paid an invoice is not relabelled by a later non-conflict reason", async () => {
		const internalAdapter = new FakeInternalAdapter();
		const ctx = createContext(internalAdapter);
		const receipt = await internalAdapter.createPaymentReceipt({
			provider: "DARAJA",
			network: "mpesa",
			provider_transaction_id: C2B_BODY.TransID,
			matched_invoice_id: "inv_1",
			raw: {
				callback: FIRST_BINDING,
				verification: c2bVerificationMarker("verification_unavailable"),
			},
		});

		await recordUnverifiedC2BConfirmation(
			ctx,
			C2B_BODY,
			"no_transaction_status_result",
		);

		expect(
			internalAdapter.receipts.get(receipt.id).raw.verification.reason,
		).toBe("verification_unavailable");
	});
});

describe("Daraja C2B confirmation bindings", () => {
	const callbackOf = (overrides: Partial<typeof C2B_BODY> = {}) =>
		parseC2BCallback({ ...C2B_BODY, ...overrides });
	const SECRET = "binding-instance-secret";

	beforeEach(() => {
		stubDarajaCollectEnv("123456");
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	test("a confirmation that names another bill reference than the validation is a conflict and is remembered", async () => {
		const redis = memoryRedis();
		await recordC2BValidationBinding(redis, SECRET, callbackOf());

		const outcome = await recordC2BConfirmationBinding(
			redis,
			SECRET,
			callbackOf({ BillRefNumber: "INV-002" }),
		);

		expect(outcome).toMatchObject({
			kind: "conflict",
			first: { bill_ref_number: "INV-001", transaction_amount: 1500 },
		});
		expect(await isC2BConflictRecorded(redis, C2B_BODY.TransID)).toBe(true);
	});

	test("a confirmation that names another amount than the validation is a conflict", async () => {
		const redis = memoryRedis();
		await recordC2BValidationBinding(redis, SECRET, callbackOf());

		const outcome = await recordC2BConfirmationBinding(
			redis,
			SECRET,
			callbackOf({ TransAmount: "16" }),
		);

		expect(outcome.kind).toBe("conflict");
	});

	test("a confirmation from another phone than the validation is accepted, then a later confirmation from a third phone conflicts", async () => {
		const redis = memoryRedis();
		await recordC2BValidationBinding(redis, SECRET, callbackOf());

		const first = await recordC2BConfirmationBinding(
			redis,
			SECRET,
			callbackOf({ MSISDN: "254722222222" }),
		);
		const repeat = await recordC2BConfirmationBinding(
			redis,
			SECRET,
			callbackOf({ MSISDN: "254722222222" }),
		);
		const third = await recordC2BConfirmationBinding(
			redis,
			SECRET,
			callbackOf({ MSISDN: "254733333333" }),
		);

		expect([first.kind, repeat.kind, third.kind]).toEqual([
			"first",
			"repeat",
			"conflict",
		]);
	});

	test("without a validation binding the first confirmation is accepted and an identical repeat is not a conflict", async () => {
		const redis = memoryRedis();

		const first = await recordC2BConfirmationBinding(
			redis,
			SECRET,
			callbackOf({ BillRefNumber: "INV-002" }),
		);
		const repeat = await recordC2BConfirmationBinding(
			redis,
			SECRET,
			callbackOf({ BillRefNumber: "INV-002" }),
		);

		expect([first.kind, repeat.kind]).toEqual(["first", "repeat"]);
		expect(await isC2BConflictRecorded(redis, C2B_BODY.TransID)).toBe(false);
	});

	test("without a validation binding a different second confirmation still conflicts", async () => {
		const redis = memoryRedis();
		await recordC2BConfirmationBinding(redis, SECRET, callbackOf());

		const outcome = await recordC2BConfirmationBinding(
			redis,
			SECRET,
			callbackOf({ BillRefNumber: "INV-002" }),
		);

		expect(outcome.kind).toBe("conflict");
	});

	test("a Redis client without setIfAbsent reports the binding as unavailable and records nothing", async () => {
		const redis = memoryRedis({ withoutSetIfAbsent: true });

		await recordC2BValidationBinding(redis, SECRET, callbackOf());
		const outcome = await recordC2BConfirmationBinding(
			redis,
			SECRET,
			callbackOf(),
		);

		expect(outcome).toEqual({ kind: "unavailable" });
		expect(await isC2BConflictRecorded(redis, C2B_BODY.TransID)).toBe(false);
	});

	test("a Redis error while storing the validation binding still accepts the validation and warns", async () => {
		const internalAdapter = new FakeInternalAdapter();
		const warn = vi.fn();

		const result = await processC2BValidation(
			partialFake<Parameters<typeof processC2BValidation>[0]>({
				internalAdapter: asInternalAdapter(internalAdapter),
				secret: SECRET,
				logger: { warn },
				options: {
					redis: {
						setIfAbsent: async () => {
							throw new Error("redis connection lost");
						},
					},
				},
			}),
			C2B_BODY,
		);

		expect(String(result.validation_response.ResultCode)).toBe("0");
		expect(warn).toHaveBeenCalledTimes(1);
	});

	test("a rejected validation stores no binding", async () => {
		const internalAdapter = new FakeInternalAdapter();
		const setIfAbsent = vi.fn(async () => true);

		const result = await processC2BValidation(
			partialFake<Parameters<typeof processC2BValidation>[0]>({
				internalAdapter: asInternalAdapter(internalAdapter),
				secret: SECRET,
				options: { redis: { setIfAbsent } },
			}),
			{ ...C2B_BODY, BillRefNumber: "INV-404" },
		);

		expect(String(result.validation_response.ResultCode)).not.toBe("0");
		expect(setIfAbsent).not.toHaveBeenCalled();
	});
});
