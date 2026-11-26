import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
	generateAccountReference,
	normalizeAccountReference,
} from "@/core/customer-balance/account-reference";
import {
	processC2BConfirmation,
	processC2BValidation,
} from "@/core/providers/daraja/process";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";

const REFERENCE = "ACC-7KQ4M2XD";
const customer = { id: "cus_1", deleted: false };

const body = (reference: string, amount: string, transId = "QKTOPUP001") => ({
	TransactionType: "Pay Bill",
	TransID: transId,
	TransTime: "20261105120000",
	TransAmount: amount,
	BusinessShortCode: "600000",
	BillRefNumber: reference,
	InvoiceNumber: "",
	OrgAccountBalance: "",
	ThirdPartyTransID: "",
	MSISDN: "254700000001",
	FirstName: "Wanjiru",
	MiddleName: "",
	LastName: "",
});

const invoice = {
	id: "inv_1",
	number: "INV-000101",
	customer_id: "cus_1",
	status: "OPEN",
	amount_due: 10_000,
	total: 10_000,
	amount_paid: 0,
	partial_payments: null,
	payment_intent_id: null,
};

type Receipt = {
	id: string;
	matched_invoice_id: string | null;
	payment_intent_id: string | null;
	raw_payload: Record<string, string>;
};

const contextWith = (receipt: Receipt | null = null) =>
	// SAFETY: the C2B processing functions read only these adapter methods, options.redis and secret.
	({
		internalAdapter: {
			findInvoiceById: async () => null,
			findInvoiceByNumber: async (number: string) =>
				number === invoice.number ? invoice : null,
			findCustomerById: async () => null,
			findCustomerByAccountReference: async (typed: string) =>
				normalizeAccountReference(typed) === REFERENCE ? customer : null,
			findPaymentAttempt: async () => null,
			findPaymentAttemptByProviderReference: async () => null,
			findHeldPaymentAttemptMatchKey: async () => null,
			findPaymentReceiptByProviderTransactionId: async () => receipt,
			findPaymentIntentByProviderTransactionId: async () => null,
			findPaymentIntentById: async () => ({
				id: "pi_1",
				metadata: { kind: "balance_funding" },
			}),
		},
		options: {
			redis: { setIfAbsent: async () => true, get: async () => null },
		},
		secret: "x".repeat(64),
	}) as never;

beforeEach(() => {
	stubDarajaCollectEnv();
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("account reference", () => {
	test("generates a 12-character reference that normalizes to itself", () => {
		const reference = generateAccountReference();

		expect(reference).toMatch(/^ACC-[A-HJ-NP-Z2-9]{8}$/);
		expect(normalizeAccountReference(reference)).toBe(reference);
	});

	test("generates a different reference each time", () => {
		const references = new Set(
			Array.from({ length: 1_000 }, generateAccountReference),
		);

		expect(references.size).toBe(1_000);
	});

	test("reads a reference typed in lower case with spaces around it", () => {
		expect(normalizeAccountReference(" acc-7kq4m2xd ")).toBe(REFERENCE);
	});

	test.each(["", "INV-000101", "ACC-7KQ4M2X", "ACC-7KQ4M2XD9", "ACC-0KQ4M2XD"])(
		"does not read %j as a reference",
		(typed) => {
			expect(normalizeAccountReference(typed)).toBeNull();
		},
	);
});

describe("paybill validation of a customer account reference", () => {
	const validate = (reference: string, amount: string) =>
		processC2BValidation(contextWith(), body(reference, amount));

	test("accepts a known reference with a whole-shilling amount", async () => {
		const result = await validate(REFERENCE, "500");

		expect(result.validation_response.ResultCode).toBe("0");
	});

	test("accepts the reference typed in lower case", async () => {
		const result = await validate(REFERENCE.toLowerCase(), "500");

		expect(result.validation_response.ResultCode).toBe("0");
	});

	test("accepts exactly KES 250,000 and refuses KES 250,001", async () => {
		expect(
			(await validate(REFERENCE, "250000")).validation_response.ResultCode,
		).toBe("0");
		expect(
			(await validate(REFERENCE, "250001")).validation_response.ResultCode,
		).toBe("C2B00013");
	});

	test("refuses an amount with cents", async () => {
		const result = await validate(REFERENCE, "500.50");

		expect(result.validation_response.ResultCode).toBe("C2B00013");
	});

	test("refuses an unknown reference", async () => {
		const result = await validate("ACC-ZZZZZZZZ", "500");

		expect(result.validation_response.ResultCode).toBe("C2B00012");
	});

	test("refuses an empty reference", async () => {
		const result = await validate("", "500");

		expect(result.validation_response.ResultCode).toBe("C2B00012");
	});

	test("still validates an invoice number against the invoice", async () => {
		const result = await validate(invoice.number, "100");

		expect(result.validation_response.ResultCode).toBe("0");
	});
});

describe("paybill confirmation of a customer account reference", () => {
	const confirm = (
		reference: string,
		amount: string,
		receipt: Receipt | null = null,
	) => processC2BConfirmation(contextWith(receipt), body(reference, amount));

	test("matches the customer for a first delivery", async () => {
		const result = await confirm(REFERENCE, "500");

		expect(result).toMatchObject({
			matched: true,
			handled: false,
			duplicate: false,
			customer_id: "cus_1",
		});
		expect(result.invoice_id).toBeUndefined();
	});

	test("leaves a payment above KES 250,000 unmatched", async () => {
		const result = await confirm(REFERENCE, "250001");

		expect(result).toMatchObject({ matched: false, handled: false });
		expect(result.customer_id).toBeUndefined();
	});

	test("leaves an unknown reference unmatched", async () => {
		const result = await confirm("ACC-ZZZZZZZZ", "500");

		expect(result).toMatchObject({ matched: false, handled: false });
	});

	test("matches the customer again for a receipt stored unmatched", async () => {
		const result = await confirm(REFERENCE, "500", {
			id: "rcpt_1",
			matched_invoice_id: null,
			payment_intent_id: null,
			raw_payload: {},
		});

		expect(result).toMatchObject({
			matched: true,
			handled: false,
			duplicate: true,
			receipt_id: "rcpt_1",
			customer_id: "cus_1",
		});
	});

	test("treats a receipt already credited to the balance as handled", async () => {
		const result = await confirm(REFERENCE, "500", {
			id: "rcpt_1",
			matched_invoice_id: null,
			payment_intent_id: "pi_1",
			raw_payload: {},
		});

		expect(result).toMatchObject({ handled: true, duplicate: true });
		expect(result.customer_id).toBeUndefined();
	});
});
