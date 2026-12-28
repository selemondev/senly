import { Currency, InvoiceStatus, PaymentIntentStatus } from "@senly/shared";
import { describe, expect, test, vi } from "vitest";

import {
	matchReceipt,
	RECEIPT_MATCH_ORDER,
	type ReceiptMatchReader,
} from "@/core/payments/match-receipt";
import { receiptPayerFitsIntentPhone } from "@/core/payments/receipt-payer-phone";
import type {
	CustomerResponse,
	InvoiceResponse,
	PaymentIntentResponse,
} from "@/core/schemas";
import type {
	PaymentAttemptMatchKeyRecord,
	PaymentAttemptRecord,
} from "@/core/types/context";

const makeCustomer = (id: string, accountReference: string): CustomerResponse =>
	// SAFETY: matchReceipt reads only id and account_reference on customer fixtures.
	({
		id,
		account_reference: accountReference,
		deleted: false,
	}) as CustomerResponse;

const makeInvoice = (
	id: string,
	number: string,
	customerId: string,
	currency: Currency = Currency.KES,
): InvoiceResponse =>
	// SAFETY: matchReceipt reads only id, number, customer_id and currency on invoice fixtures.
	({
		id,
		number,
		customer_id: customerId,
		currency,
		status: InvoiceStatus.OPEN,
		amount_due: 150_000,
		amount_paid: 0,
		total: 150_000,
	}) as InvoiceResponse;

const makeIntent = (
	id: string,
	invoiceId: string | null,
	overrides: Partial<Omit<PaymentIntentResponse, "currency">> & {
		currency?: Currency;
	} = {},
): PaymentIntentResponse =>
	// SAFETY: matchReceipt reads only id, invoice_id, provider and currency on intent fixtures.
	({
		id,
		customer_id: "cus_default",
		invoice_id: invoiceId,
		amount: 150_000,
		currency: Currency.KES,
		provider: "DARAJA",
		status: PaymentIntentStatus.PROCESSING,
		...overrides,
	}) as PaymentIntentResponse;

const makeAttempt = (
	id: string,
	paymentIntentId: string,
	overrides: Partial<PaymentAttemptRecord> = {},
): PaymentAttemptRecord =>
	// SAFETY: matchReceipt reads only id, payment_intent_id, provider, network, flow and provider_reference.
	({
		id,
		payment_intent_id: paymentIntentId,
		provider: "DARAJA",
		network: "mpesa",
		account: "600000",
		flow: "PUSH_PROMPT",
		status: "PENDING",
		provider_reference: null,
		reference: paymentIntentId,
		amount: 150_000,
		currency: Currency.KES,
		...overrides,
	}) as PaymentAttemptRecord;

const makeMatchKey = (
	attemptId: string,
	matchKey: string,
	overrides: Partial<PaymentAttemptMatchKeyRecord> = {},
): PaymentAttemptMatchKeyRecord => ({
	id: `mk_${matchKey}`,
	attempt_id: attemptId,
	provider: "DARAJA",
	network: "mpesa",
	match_key: matchKey,
	group_id: null,
	offset: null,
	active: true,
	reserved: true,
	released_at: null,
	quarantine_until: null,
	created_at: new Date(0),
	updated_at: new Date(0),
	...overrides,
});

interface FixtureData {
	attempts?: readonly PaymentAttemptRecord[];
	matchKeys?: readonly PaymentAttemptMatchKeyRecord[];
	intents?: readonly PaymentIntentResponse[];
	invoices?: readonly InvoiceResponse[];
	customers?: readonly CustomerResponse[];
}

const createReader = (data: FixtureData) => {
	const attempts = data.attempts ?? [];
	const matchKeys = data.matchKeys ?? [];
	const intents = data.intents ?? [];
	const invoices = data.invoices ?? [];
	const customers = data.customers ?? [];

	const reader: ReceiptMatchReader = {
		findPaymentAttempt: vi.fn(
			async (id: string) => attempts.find((row) => row.id === id) ?? null,
		),
		findPaymentAttemptByProviderReference: vi.fn(
			async (provider: string, reference: string) =>
				attempts.find(
					(row) =>
						row.provider === provider && row.provider_reference === reference,
				) ?? null,
		),
		findHeldPaymentAttemptMatchKey: vi.fn(
			async (provider: string, network: string, key: string) =>
				matchKeys.find(
					(row) =>
						row.provider === provider &&
						row.network === network &&
						row.match_key === key &&
						row.active &&
						row.reserved,
				) ?? null,
		),
		findPaymentIntentById: vi.fn(
			async (id: string) => intents.find((row) => row.id === id) ?? null,
		),
		findInvoiceById: vi.fn(
			async (id: string) => invoices.find((row) => row.id === id) ?? null,
		),
		findInvoiceByNumber: vi.fn(async (number: string) => {
			const normalized = number.trim().toUpperCase();
			return invoices.find((row) => row.number === normalized) ?? null;
		}),
		findCustomerById: vi.fn(
			async (id: string) => customers.find((row) => row.id === id) ?? null,
		),
		findCustomerByAccountReference: vi.fn(async (reference: string) => {
			const normalized = reference.trim().toUpperCase();
			return (
				customers.find((row) => row.account_reference === normalized) ?? null
			);
		}),
	};
	return reader;
};

describe("matchReceipt fixed order", () => {
	test("exposes the six-step fixed matching order", () => {
		expect(RECEIPT_MATCH_ORDER).toEqual([
			"adapter_hint",
			"push_prompt",
			"attempt_match_key",
			"invoice_reference",
			"account_reference",
			"unmatched",
		]);
	});

	test("step 1: matches only by adapter hint", async () => {
		const invoice = makeInvoice("inv_hint", "INV-HINT", "cus_1");
		const intent = makeIntent("pi_hint", invoice.id);
		const attempt = makeAttempt("pat_hint", intent.id, {
			flow: "PAYER_TRANSFER",
			provider_reference: "prov_hint_1",
		});
		const reader = createReader({
			attempts: [attempt],
			intents: [intent],
			invoices: [invoice],
		});

		const result = await matchReceipt(reader, {
			provider: "DARAJA",
			network: "mpesa",
			currency: Currency.KES,
			adapterHint: { kind: "attempt", attemptId: attempt.id },
		});

		expect(result).toEqual({
			matched: true,
			step: "adapter_hint",
			target: "payment_intent",
			paymentIntent: intent,
			attempt,
			invoice,
		});
		expect(reader.findHeldPaymentAttemptMatchKey).not.toHaveBeenCalled();
		expect(reader.findInvoiceByNumber).not.toHaveBeenCalled();
		expect(reader.findCustomerByAccountReference).not.toHaveBeenCalled();
	});

	test("step 1: supports provider_reference, payment_intent, invoice and customer adapter hints", async () => {
		const customer = makeCustomer("cus_hint", "ACC-HINT0001");
		const invoice = makeInvoice("inv_hint", "INV-HINT01", customer.id);
		const intent = makeIntent("pi_hint", invoice.id);
		const attempt = makeAttempt("pat_hint", intent.id, {
			provider_reference: "ref_hint_1",
		});
		const reader = createReader({
			attempts: [attempt],
			intents: [intent],
			invoices: [invoice],
			customers: [customer],
		});

		expect(
			await matchReceipt(reader, {
				provider: "DARAJA",
				network: "mpesa",
				currency: Currency.KES,
				adapterHint: {
					kind: "provider_reference",
					providerReference: "ref_hint_1",
				},
			}),
		).toMatchObject({
			step: "adapter_hint",
			target: "payment_intent",
			attempt,
			paymentIntent: intent,
		});
		expect(
			await matchReceipt(reader, {
				provider: "DARAJA",
				network: "mpesa",
				currency: Currency.KES,
				adapterHint: { kind: "payment_intent", paymentIntentId: intent.id },
			}),
		).toMatchObject({
			step: "adapter_hint",
			target: "payment_intent",
			paymentIntent: intent,
		});
		expect(
			await matchReceipt(reader, {
				provider: "DARAJA",
				network: "mpesa",
				currency: Currency.KES,
				adapterHint: { kind: "invoice", invoiceId: invoice.id },
			}),
		).toMatchObject({
			step: "adapter_hint",
			target: "invoice",
			invoice,
		});
		expect(
			await matchReceipt(reader, {
				provider: "DARAJA",
				network: "mpesa",
				currency: Currency.KES,
				adapterHint: { kind: "customer", customerId: customer.id },
			}),
		).toMatchObject({
			step: "adapter_hint",
			target: "customer",
			customer,
		});
	});

	test("step 2: matches only by push prompt link", async () => {
		const invoice = makeInvoice("inv_prompt", "INV-PROMPT", "cus_1");
		const intent = makeIntent("pi_prompt", invoice.id);
		const attempt = makeAttempt("pat_prompt", intent.id, {
			flow: "PUSH_PROMPT",
			provider_reference: "ws_CO_PROMPT_001",
		});
		const reader = createReader({
			attempts: [attempt],
			intents: [intent],
			invoices: [invoice],
		});

		const result = await matchReceipt(reader, {
			provider: "DARAJA",
			network: "mpesa",
			currency: Currency.KES,
			pushPromptReference: "ws_CO_PROMPT_001",
		});

		expect(result).toEqual({
			matched: true,
			step: "push_prompt",
			target: "payment_intent",
			paymentIntent: intent,
			attempt,
			invoice,
		});
		expect(reader.findHeldPaymentAttemptMatchKey).not.toHaveBeenCalled();
		expect(reader.findInvoiceByNumber).not.toHaveBeenCalled();
		expect(reader.findCustomerByAccountReference).not.toHaveBeenCalled();
	});

	test("step 2: ignores non-push-prompt attempts when matching pushPromptReference", async () => {
		const intent = makeIntent("pi_transfer", null);
		const attempt = makeAttempt("pat_transfer", intent.id, {
			flow: "PAYER_TRANSFER",
			provider_reference: "tx_ref_001",
		});
		const reader = createReader({ attempts: [attempt], intents: [intent] });

		const result = await matchReceipt(reader, {
			provider: "DARAJA",
			network: "mpesa",
			currency: Currency.KES,
			pushPromptReference: "tx_ref_001",
		});

		expect(result).toEqual({
			matched: false,
			step: "unmatched",
			target: null,
		});
	});

	test("step 3: matches only by held attempt match key", async () => {
		const invoice = makeInvoice("inv_mk", "INV-MK001", "cus_1");
		const intent = makeIntent("pi_mk", invoice.id);
		const attempt = makeAttempt("pat_mk", intent.id, {
			flow: "PAYER_TRANSFER",
		});
		const matchKey = makeMatchKey(attempt.id, "MK-REF-001");
		const reader = createReader({
			attempts: [attempt],
			matchKeys: [matchKey],
			intents: [intent],
			invoices: [invoice],
		});

		const result = await matchReceipt(reader, {
			provider: "DARAJA",
			network: "mpesa",
			currency: Currency.KES,
			matchKeys: ["MK-MISSING", "MK-REF-001"],
		});

		expect(result).toEqual({
			matched: true,
			step: "attempt_match_key",
			target: "payment_intent",
			paymentIntent: intent,
			attempt,
			matchKey,
			invoice,
		});
		expect(reader.findInvoiceByNumber).not.toHaveBeenCalled();
		expect(reader.findCustomerByAccountReference).not.toHaveBeenCalled();
	});

	test("step 3: skips released match keys and falls through", async () => {
		const invoice = makeInvoice("inv_fall", "INV-FALL01", "cus_1");
		const intent = makeIntent("pi_mk", "inv_other");
		const attempt = makeAttempt("pat_mk", intent.id, {
			flow: "PAYER_TRANSFER",
		});
		const releasedKey = makeMatchKey(attempt.id, "INV-FALL01", {
			active: false,
			reserved: true,
		});
		const reader = createReader({
			attempts: [attempt],
			matchKeys: [releasedKey],
			intents: [intent],
			invoices: [invoice],
		});

		const result = await matchReceipt(reader, {
			provider: "DARAJA",
			network: "mpesa",
			currency: Currency.KES,
			matchKeys: ["INV-FALL01"],
			accountReference: "INV-FALL01",
		});

		expect(result).toEqual({
			matched: true,
			step: "invoice_reference",
			target: "invoice",
			invoice,
		});
	});

	test("step 4: matches only by invoice reference", async () => {
		const invoice = makeInvoice("inv_only", "INV-000150", "cus_1");
		const reader = createReader({ invoices: [invoice] });

		const result = await matchReceipt(reader, {
			provider: "DARAJA",
			network: "mpesa",
			currency: Currency.KES,
			accountReference: " inv-000150 ",
		});

		expect(result).toEqual({
			matched: true,
			step: "invoice_reference",
			target: "invoice",
			invoice,
		});
		expect(reader.findCustomerByAccountReference).not.toHaveBeenCalled();
	});

	test("step 5: matches only by customer account reference", async () => {
		const customer = makeCustomer("cus_only", "ACC-7KQ4M2XD");
		const reader = createReader({ customers: [customer] });

		const result = await matchReceipt(reader, {
			provider: "DARAJA",
			network: "mpesa",
			currency: Currency.KES,
			accountReference: "acc-7kq4m2xd",
		});

		expect(result).toEqual({
			matched: true,
			step: "account_reference",
			target: "customer",
			customer,
		});
	});

	test("step 6: returns unmatched when nothing matches", async () => {
		const reader = createReader({});

		const result = await matchReceipt(reader, {
			provider: "DARAJA",
			network: "mpesa",
			currency: Currency.KES,
			adapterHint: { kind: "payment_intent", paymentIntentId: "pi_missing" },
			pushPromptReference: "ws_CO_MISSING",
			matchKeys: ["MISSING-KEY"],
			invoiceReference: "INV-MISSING",
			accountReference: "ACC-MISSING1",
		});

		expect(result).toEqual({
			matched: false,
			step: "unmatched",
			target: null,
		});
	});

	test("priority: step 1 (adapter hint) beats steps 2, 3, 4 and 5", async () => {
		const inv1 = makeInvoice("inv_1", "INV-001", "cus_1");
		const inv2 = makeInvoice("inv_2", "INV-002", "cus_2");
		const inv3 = makeInvoice("inv_3", "INV-003", "cus_3");
		const inv4 = makeInvoice("inv_4", "INV-004", "cus_4");
		const cus5 = makeCustomer("cus_5", "ACC-55555555");
		const pi1 = makeIntent("pi_1", inv1.id);
		const pi2 = makeIntent("pi_2", inv2.id);
		const pi3 = makeIntent("pi_3", inv3.id);
		const attempt1 = makeAttempt("pat_1", pi1.id);
		const attempt2 = makeAttempt("pat_2", pi2.id, {
			flow: "PUSH_PROMPT",
			provider_reference: "ws_CO_2",
		});
		const attempt3 = makeAttempt("pat_3", pi3.id, { flow: "PAYER_TRANSFER" });
		const reader = createReader({
			attempts: [attempt1, attempt2, attempt3],
			matchKeys: [makeMatchKey(attempt3.id, "KEY-3")],
			intents: [pi1, pi2, pi3],
			invoices: [inv1, inv2, inv3, inv4],
			customers: [cus5],
		});

		const result = await matchReceipt(reader, {
			provider: "DARAJA",
			network: "mpesa",
			currency: Currency.KES,
			adapterHint: { kind: "attempt", attemptId: attempt1.id },
			pushPromptReference: "ws_CO_2",
			matchKeys: ["KEY-3"],
			invoiceReference: inv4.number,
			accountReference: cus5.account_reference,
		});

		expect(result).toMatchObject({
			matched: true,
			step: "adapter_hint",
			target: "payment_intent",
			paymentIntent: pi1,
			invoice: inv1,
		});
		expect(reader.findPaymentAttemptByProviderReference).not.toHaveBeenCalled();
		expect(reader.findHeldPaymentAttemptMatchKey).not.toHaveBeenCalled();
		expect(reader.findInvoiceByNumber).not.toHaveBeenCalled();
		expect(reader.findCustomerByAccountReference).not.toHaveBeenCalled();
	});

	test("priority: step 2 (push prompt) beats steps 3, 4 and 5", async () => {
		const inv2 = makeInvoice("inv_2", "INV-002", "cus_2");
		const inv3 = makeInvoice("inv_3", "INV-003", "cus_3");
		const inv4 = makeInvoice("inv_4", "INV-004", "cus_4");
		const cus5 = makeCustomer("cus_5", "ACC-55555555");
		const pi2 = makeIntent("pi_2", inv2.id);
		const pi3 = makeIntent("pi_3", inv3.id);
		const attempt2 = makeAttempt("pat_2", pi2.id, {
			flow: "PUSH_PROMPT",
			provider_reference: "ws_CO_2",
		});
		const attempt3 = makeAttempt("pat_3", pi3.id, { flow: "PAYER_TRANSFER" });
		const reader = createReader({
			attempts: [attempt2, attempt3],
			matchKeys: [makeMatchKey(attempt3.id, "KEY-3")],
			intents: [pi2, pi3],
			invoices: [inv2, inv3, inv4],
			customers: [cus5],
		});

		const result = await matchReceipt(reader, {
			provider: "DARAJA",
			network: "mpesa",
			currency: Currency.KES,
			pushPromptReference: "ws_CO_2",
			matchKeys: ["KEY-3"],
			invoiceReference: inv4.number,
			accountReference: cus5.account_reference,
		});

		expect(result).toMatchObject({
			matched: true,
			step: "push_prompt",
			target: "payment_intent",
			paymentIntent: pi2,
			invoice: inv2,
		});
		expect(reader.findHeldPaymentAttemptMatchKey).not.toHaveBeenCalled();
		expect(reader.findInvoiceByNumber).not.toHaveBeenCalled();
		expect(reader.findCustomerByAccountReference).not.toHaveBeenCalled();
	});

	test("priority: step 3 (attempt match key) beats steps 4 and 5", async () => {
		const inv3 = makeInvoice("inv_3", "INV-003", "cus_3");
		const inv4 = makeInvoice("inv_4", "INV-004", "cus_4");
		const cus5 = makeCustomer("cus_5", "ACC-55555555");
		const pi3 = makeIntent("pi_3", inv3.id);
		const attempt3 = makeAttempt("pat_3", pi3.id, { flow: "PAYER_TRANSFER" });
		const reader = createReader({
			attempts: [attempt3],
			matchKeys: [makeMatchKey(attempt3.id, inv4.number!)],
			intents: [pi3],
			invoices: [inv3, inv4],
			customers: [cus5],
		});

		const result = await matchReceipt(reader, {
			provider: "DARAJA",
			network: "mpesa",
			currency: Currency.KES,
			matchKeys: [inv4.number!],
			invoiceReference: inv4.number,
			accountReference: cus5.account_reference,
		});

		expect(result).toMatchObject({
			matched: true,
			step: "attempt_match_key",
			target: "payment_intent",
			paymentIntent: pi3,
			invoice: inv3,
		});
		expect(reader.findInvoiceByNumber).not.toHaveBeenCalled();
		expect(reader.findCustomerByAccountReference).not.toHaveBeenCalled();
	});

	test("priority: step 4 (invoice reference) beats step 5 (account reference)", async () => {
		const inv4 = makeInvoice("inv_4", "INV-004", "cus_4");
		const cus5 = makeCustomer("cus_5", "ACC-55555555");
		const reader = createReader({ invoices: [inv4], customers: [cus5] });

		const result = await matchReceipt(reader, {
			provider: "DARAJA",
			network: "mpesa",
			currency: Currency.KES,
			invoiceReference: inv4.number,
			accountReference: cus5.account_reference,
		});

		expect(result).toEqual({
			matched: true,
			step: "invoice_reference",
			target: "invoice",
			invoice: inv4,
		});
		expect(reader.findCustomerByAccountReference).not.toHaveBeenCalled();
	});

	test("rejects cross-currency matches and stops as unmatched instead of falling through", async () => {
		const usdInvoice = makeInvoice(
			"inv_usd",
			"INV-USD1",
			"cus_1",
			Currency.USD,
		);
		const cus = makeCustomer("cus_1", "ACC-11111111");
		const reader = createReader({ invoices: [usdInvoice], customers: [cus] });

		const result = await matchReceipt(reader, {
			provider: "DARAJA",
			network: "mpesa",
			currency: Currency.KES,
			invoiceReference: usdInvoice.number,
			accountReference: cus.account_reference,
		});

		expect(result).toEqual({
			matched: false,
			step: "unmatched",
			target: null,
		});
		expect(reader.findCustomerByAccountReference).not.toHaveBeenCalled();

		const usdIntent = makeIntent("pi_usd", usdInvoice.id, {
			currency: Currency.USD,
		});
		const usdAttempt = makeAttempt("pat_usd", usdIntent.id, {
			flow: "PAYER_TRANSFER",
			currency: Currency.USD,
		});
		const keyReader = createReader({
			attempts: [usdAttempt],
			matchKeys: [makeMatchKey(usdAttempt.id, "MK-USD")],
			intents: [usdIntent],
			invoices: [usdInvoice],
			customers: [cus],
		});
		expect(
			await matchReceipt(keyReader, {
				provider: "DARAJA",
				network: "mpesa",
				currency: Currency.KES,
				matchKeys: ["MK-USD"],
				accountReference: cus.account_reference,
			}),
		).toEqual({
			matched: false,
			step: "unmatched",
			target: null,
		});
		expect(keyReader.findCustomerByAccountReference).not.toHaveBeenCalled();
	});
});

test("matches a verified international receipt phone with or without the leading plus", () => {
	for (const phone of ["256772123456", "+256772123456"]) {
		const receipt = {
			normalized_payer_phone_number: phone,
			payer_is_masked: false,
		};
		expect(receiptPayerFitsIntentPhone(receipt, "+256772123456")).toBe(true);
		expect(receiptPayerFitsIntentPhone(receipt, "+254772123456")).toBe(false);
	}
	expect(
		receiptPayerFitsIntentPhone(
			{ normalized_payer_phone_number: "broken", payer_is_masked: false },
			"broken",
		),
	).toBe(false);
});
