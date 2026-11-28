import { InvoiceStatus } from "@senly/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { processC2BValidation } from "@/core/providers/daraja/process";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";

const invoice = {
	id: "inv_cents",
	number: "INV-000101",
	customer_id: "cus_1",
	status: InvoiceStatus.OPEN,
	amount_due: 10_050,
	total: 10_050,
	amount_paid: 0,
	partial_payments: null,
};

const validation = (transAmount: string) => ({
	TransactionType: "Pay Bill",
	TransID: "QKVALID001",
	TransTime: "20261105120000",
	TransAmount: transAmount,
	BusinessShortCode: "600000",
	BillRefNumber: invoice.number,
	InvoiceNumber: "",
	OrgAccountBalance: "",
	ThirdPartyTransID: "",
	MSISDN: "254700000001",
	FirstName: "Wanjiru",
	MiddleName: "",
	LastName: "",
});

// SAFETY: processC2BValidation reads only findHeldPaymentAttemptMatchKey, findInvoiceByNumber, options.redis, options.invoices and secret.
const context = {
	internalAdapter: {
		findHeldPaymentAttemptMatchKey: async () => null,
		findInvoiceByNumber: async (number: string) =>
			number === invoice.number ? invoice : null,
	},
	options: {
		redis: {
			setIfAbsent: async () => true,
			get: async () => null,
		},
	},
	secret: "x".repeat(64),
} as never;

describe("Daraja C2B validation amounts", () => {
	beforeEach(() => {
		stubDarajaCollectEnv();
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	test("accepts the whole-shilling amount due of an invoice whose amount due has cents", async () => {
		const result = await processC2BValidation(context, validation("101"));

		expect(result.validation_response).toEqual({
			ResultCode: "0",
			ResultDesc: "Accepted",
		});
	});

	test("rejects a TransAmount with cents as C2B00013 even when it equals the amount due", async () => {
		const result = await processC2BValidation(context, validation("100.50"));

		expect(result.validation_response).toEqual({
			ResultCode: "C2B00013",
			ResultDesc: "Rejected",
		});
	});
});
