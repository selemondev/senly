import { describe, expect, test } from "vitest";

import {
	type DocumentContext,
	renderDocumentFor,
} from "@/core/api/routes/invoices/documents";
import { applyEmailBrand } from "@/core/emails/brand";
import type { EmailData } from "@/core/emails/writers";
import { paymentLines } from "@/core/payments/payment-line";
import { readNetworkDirectory } from "@/core/providers/load";
import { buildEmailContent } from "@/core/queue/workers/worker.config";
import type {
	CustomerResponse,
	InvoiceResponse,
	PaymentIntentResponse,
} from "@/core/schemas";
import type { PaymentAttemptRecord } from "@/core/types/context";
import { buildInvoicePaymentUrl } from "@/core/utils/checkout-links";

const GOLDEN = new URL("./golden/", import.meta.url);
const TIME_ZONE = "Africa/Nairobi";
const unix = (iso: string) => Date.parse(iso) / 1000;

// SAFETY: the document, the paid email and the payment lines read only these invoice fields.
const invoice = {
	id: "in_01939f2e-8c1d-7a3b-9d4e-0123456789ab",
	object: "invoice",
	number: "INV-000042",
	status: "PAID",
	currency: "KES",
	customer_id: "cus_01939f2e-8c1d-7a3b-9d4e-0123456789ac",
	subscription_id: null,
	customer_name: "Amina Wanjiru",
	customer_email: "amina@example.test",
	customer_phone: "254712345678",
	description: "Discount code SAVE10 applied.",
	created_at: unix("2026-11-01T10:00:00Z"),
	finalized_at: unix("2026-11-01T10:00:00Z"),
	due_date: unix("2026-11-14T04:30:00Z"),
	paid_at: unix("2026-11-02T08:15:00Z"),
	subtotal: 150_000,
	discount: 15_000,
	tax: 0,
	total: 135_000,
	balance_applied: 0,
	amount_paid: 135_000,
	amount_due: 0,
	lines: [
		{
			description: "Pro plan",
			quantity: 1,
			unit_amount: 150_000,
			amount: 150_000,
			period: {
				start: unix("2026-11-01T10:00:00Z"),
				end: unix("2026-12-01T10:00:00Z"),
			},
		},
	],
} as InvoiceResponse;

// SAFETY: the payment lines read only these payment intent fields.
const failed = {
	id: "pi_01939f2e-8c1d-7a3b-9d4e-0123456789ad",
	status: "FAILED",
	provider: "DARAJA",
	amount: 135_000,
	currency: "KES",
	completed_at: null,
	provider_metadata: { checkout_request_id: "ws_CO_011120260810" },
} as PaymentIntentResponse;

// SAFETY: the payment lines read only these payment intent fields.
const paid = {
	id: "pi_01939f2e-8c1d-7a3b-9d4e-0123456789ae",
	status: "SUCCEEDED",
	provider: "DARAJA",
	amount: 135_000,
	currency: "KES",
	completed_at: unix("2026-11-02T08:15:00Z"),
	provider_metadata: {
		checkout_request_id: "ws_CO_021120260815",
		provider_receipt_number: "SGH7X2K9QZ",
	},
} as PaymentIntentResponse;

// SAFETY: the document reads only the customer's billing time zone.
const customer = {
	id: invoice.customer_id,
	email: "amina@example.test",
	time_zone: TIME_ZONE,
} as CustomerResponse;

const context: DocumentContext = {
	appName: "Acme Cloud",
	networkDirectory: readNetworkDirectory(),
	options: {
		billingTimeZone: TIME_ZONE,
		invoices: {
			seller: {
				name: "Acme Cloud Ltd",
				address: ["Riverside Drive 14", "Nairobi"],
				taxPin: "P051234567X",
				email: "billing@acme.test",
			},
		},
	},
	internalAdapter: {
		findCustomerById: async () => customer,
		findSubscriptionById: async () => null,
		findPaymentIntentsByInvoice: async () => [failed, paid],
		findLatestPaymentAttempts: async () => new Map(),
	},
};

const receiptEmail: EmailData<"invoice.paid"> = {
	invoice_id: invoice.id,
	invoice_number: "INV-000042",
	amount_paid: invoice.amount_paid,
	receipt_link: `${buildInvoicePaymentUrl("https://billing.acme.test", "pay_9QZ2fK7xLm")}/receipt.pdf`,
};

describe("a KES 1,500 Pro invoice with SAVE10, paid by M-PESA", () => {
	test("the invoice document equals the golden file", async () => {
		const pdf = await renderDocumentFor(context, invoice, "invoice");

		expect(pdf).toEqual(
			await Bun.file(new URL("invoice-mpesa-save10.pdf", GOLDEN)).bytes(),
		);
	});

	test("the receipt document equals the golden file", async () => {
		const pdf = await renderDocumentFor(context, invoice, "receipt");

		expect(pdf).toEqual(
			await Bun.file(new URL("receipt-mpesa-save10.pdf", GOLDEN)).bytes(),
		);
	});

	test("the receipt email equals the golden file", async () => {
		const email = applyEmailBrand(
			buildEmailContent("invoice.paid", receiptEmail, TIME_ZONE),
			{ name: "Acme Cloud" },
		);

		expect(email).toEqual(
			await Bun.file(new URL("receipt-email-mpesa-save10.json", GOLDEN)).json(),
		);
	});
});

const settledOn = (network: string): Map<string, PaymentAttemptRecord> =>
	new Map([
		[
			paid.id,
			// SAFETY: the payment lines read only the attempt's status and network.
			{ status: "SUCCEEDED", network } as PaymentAttemptRecord,
		],
	]);

const twoNetworks = [
	{ id: "mpesa", name: "M-PESA", provider: "DARAJA" },
	{ id: "airtel", name: "Airtel Money", provider: "DARAJA" },
];

describe("paymentLines", () => {
	test("lists settled payments oldest first and names the provider's single network when no network is stored", async () => {
		const lines = await paymentLines(
			{
				networkDirectory: readNetworkDirectory(),
				internalAdapter: {
					findPaymentIntentsByInvoice: async () => [
						failed,
						paid,
						{
							...paid,
							id: "pi_01939f2e-8c1d-7a3b-9d4e-0123456789af",
							amount: 20_000,
							completed_at: unix("2026-11-01T12:00:00Z"),
							provider_metadata: null,
						},
					],
					findLatestPaymentAttempts: async () => new Map(),
				},
			},
			invoice,
		);

		expect(lines).toEqual([
			{
				text: "M-PESA",
				amount: { amount: 20_000, currency: "KES" },
				paidAt: unix("2026-11-01T12:00:00Z"),
			},
			{
				text: "M-PESA SGH7X2K9QZ",
				amount: { amount: 135_000, currency: "KES" },
				paidAt: unix("2026-11-02T08:15:00Z"),
			},
		]);
	});

	test("names the network stored on the settled attempt", async () => {
		const [line] = await paymentLines(
			{
				networkDirectory: twoNetworks,
				internalAdapter: {
					findPaymentIntentsByInvoice: async () => [paid],
					findLatestPaymentAttempts: async () => settledOn("airtel"),
				},
			},
			invoice,
		);

		expect(line?.text).toBe("Airtel Money SGH7X2K9QZ");
	});

	test("prints neutral wording when neither a stored network nor a single provider network resolves", async () => {
		const texts = await Promise.all(
			[new Map(), settledOn("unknown")].map(async (attempts) => {
				const [line] = await paymentLines(
					{
						networkDirectory: twoNetworks,
						internalAdapter: {
							findPaymentIntentsByInvoice: async () => [paid],
							findLatestPaymentAttempts: async () => attempts,
						},
					},
					invoice,
				);
				return line?.text;
			}),
		);

		expect(texts).toEqual([
			"Payment network SGH7X2K9QZ",
			"Payment network SGH7X2K9QZ",
		]);
	});
});
