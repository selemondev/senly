import { daraja } from "@senly/provider/daraja";
import { beforeAll, describe, expect, test, vi } from "vitest";

import {
	type DocumentContext,
	renderDocumentFor,
} from "@/core/api/routes/invoices/documents";
import {
	paymentAttemptResponse,
	paymentIntentResponse,
} from "@/core/db/adapters/internal/responses/billing";
import { applyEmailBrand } from "@/core/emails/brand";
import { writeEmailContent } from "@/core/emails/writers";
import {
	enqueueInvoicePaidEmail,
	type PaidEmailContext,
} from "@/core/invoices/paid-email";
import { toPaymentReceiptResponse } from "@/core/payments/credit-payment-receipt";
import { announceLinkedPaymentReceipt } from "@/core/payments/linked-payment-receipt";
import {
	paymentLineForAttempt,
	paymentLineForReceipt,
	paymentLines,
} from "@/core/payments/payment-line";
import type { PaymentErrorRegistry } from "@/core/payments/provider-errors";
import { readNetworkDirectory } from "@/core/providers/load";
import {
	buildEmailContent,
	resolveEmailJobPaymentLines,
} from "@/core/queue/workers/worker.config";
import type {
	CustomerResponse,
	EventResponse,
	InvoiceResponse,
	PaymentIntentResponse,
} from "@/core/schemas";
import type {
	InternalAdapter,
	PaymentAttemptRecord,
	PaymentReceiptRecord,
} from "@/core/types/context";
import type { DbPaymentIntent } from "@/core/types/db/schema/db";
import type {
	EmailJobData,
	InternalQueues,
} from "@/core/types/queues.interface";
import { partialFake } from "@/test-support/partial-fake";
import { installCatalog } from "@/test-support/provider-scope";

beforeAll(() =>
	installCatalog({
		providers: { DARAJA: daraja() },
		transfers: [],
		mode: "test",
	}),
);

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
	amount: 135_000,
	currency: "KES",
	completed_at: null,
} as PaymentIntentResponse;

// SAFETY: the payment lines read only these payment intent fields.
const paid = {
	id: "pi_01939f2e-8c1d-7a3b-9d4e-0123456789ae",
	status: "SUCCEEDED",
	amount: 135_000,
	currency: "KES",
	completed_at: unix("2026-11-02T08:15:00Z"),
} as PaymentIntentResponse;

// SAFETY: the document reads only the customer's billing time zone.
const customer = {
	id: invoice.customer_id,
	email: "amina@example.test",
	time_zone: TIME_ZONE,
} as CustomerResponse;

const paidAttemptMap = (
	network: string | null = null,
): Map<string, PaymentAttemptRecord> => {
	const attempt = partialFake<PaymentAttemptRecord>({
		status: "SUCCEEDED",
		provider: "DARAJA",
		raw: {
			checkout_request_id: "ws_CO_021120260815",
			provider_receipt_number: "SGH7X2K9QZ",
		},
	});
	// SAFETY: tests exercise both populated and null network values on PaymentAttemptRecord.
	attempt.network = network as string;
	return new Map([[paid.id, attempt]]);
};

const context: DocumentContext = {
	appName: "Acme Cloud",
	get networkDirectory() {
		return readNetworkDirectory();
	},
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
		findLatestPaymentAttempts: async () => paidAttemptMap(),
	},
};

const enqueuePaidJob = async (
	intents: readonly PaymentIntentResponse[] = [failed, paid],
): Promise<EmailJobData> => {
	const queued: EmailJobData[] = [];
	const paidContext: PaidEmailContext = {
		baseURL: "https://billing.acme.test",
		networkDirectory: context.networkDirectory,
		// SAFETY: enqueueInvoicePaidEmail only invokes queues.email.add.
		internalQueues: {
			email: {
				add: async (_name: string, job: EmailJobData) => {
					queued.push(job);
					return { id: "email-job-1" };
				},
			},
		} as InternalQueues,
		internalAdapter: {
			findInvoiceById: async () => invoice,
			findCustomerById: async () => customer,
			ensureInvoicePaymentToken: async () => "pay_9QZ2fK7xLm",
			findPaymentIntentsByInvoice: async () => [...intents],
			findLatestPaymentAttempts: async () => paidAttemptMap(),
		},
	};
	await enqueueInvoicePaidEmail(paidContext, invoice.id);
	expect(queued).toHaveLength(1);
	return queued[0]!;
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

	test("the receipt email through enqueueInvoicePaidEmail, resolveEmailJobPaymentLines and buildEmailContent equals the golden file", async () => {
		const queued = await enqueuePaidJob();
		expect(queued.type).toBe("invoice.paid");
		if (queued.type !== "invoice.paid") return;
		expect(queued.data.payment_lines).toEqual(["M-PESA SGH7X2K9QZ"]);
		expect(queued.data.currency).toBe("KES");

		const resolved = await resolveEmailJobPaymentLines(
			{ context, internalAdapter: context.internalAdapter },
			queued,
		);
		const email = applyEmailBrand(
			buildEmailContent(resolved.type, resolved.data, TIME_ZONE),
			{ name: "Acme Cloud" },
		);

		expect(email).toEqual(
			await Bun.file(new URL("receipt-email-mpesa-save10.json", GOLDEN)).json(),
		);
	});
});

const settledOn = (network: string): Map<string, PaymentAttemptRecord> =>
	paidAttemptMap(network);

const twoNetworks = [
	{ id: "mpesa", name: "M-PESA", provider: "DARAJA" },
	{ id: "airtel", name: "Airtel Money", provider: "DARAJA" },
];

describe("paymentLines", () => {
	test("a missing provider never borrows the historical default network or an unrelated explorer", () => {
		const networkDirectory = [
			{
				provider: "DARAJA",
				id: "mpesa",
				name: "M-PESA",
				explorerTxTemplate: "https://example.test/{tx}",
			},
		];
		for (const receipt of [{}, { provider: "other", network: "mpesa" }]) {
			expect(
				paymentLineForReceipt(
					{ ...receipt, provider_transaction_id: "receipt1" },
					{ networkDirectory },
				),
			).toEqual({ text: "Payment network receipt1", explorer_url: null });
		}
	});
	test("names only payments with a known provider and lists them oldest first", async () => {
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
						},
					],
					findLatestPaymentAttempts: async () => paidAttemptMap(),
				},
			},
			invoice,
		);

		expect(lines).toEqual([
			{
				text: "Payment network",
				amount: { amount: 20_000, currency: "KES" },
				paidAt: unix("2026-11-01T12:00:00Z"),
				recipient: null,
			},
			{
				text: "M-PESA SGH7X2K9QZ",
				amount: { amount: 135_000, currency: "KES" },
				paidAt: unix("2026-11-02T08:15:00Z"),
				recipient: null,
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
			[paidAttemptMap(), settledOn("unknown")].map(async (attempts) => {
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

	test("reads a frozen network directory and supplies payment_lines to invoice.paid email writers", async () => {
		const directory = readNetworkDirectory();
		expect(Object.isFrozen(directory)).toBe(true);
		expect(directory.every((entry) => Object.isFrozen(entry))).toBe(true);

		const queued = await enqueuePaidJob();
		const defaults = buildEmailContent(queued.type, queued.data, TIME_ZONE);
		const custom = await writeEmailContent(
			{
				"invoice.paid": (data, writerCtx) => ({
					...writerCtx.defaults,
					text: `${writerCtx.defaults.text}\n${(data.payment_lines ?? []).join("\n")}`,
				}),
			},
			queued,
			TIME_ZONE,
			defaults,
		);
		expect(custom.text).toContain("M-PESA SGH7X2K9QZ");
	});

	test("enqueueInvoicePaidEmail passes an explicit empty array when no settled payments exist", async () => {
		const queued = await enqueuePaidJob([failed]);
		expect(queued.type).toBe("invoice.paid");
		if (queued.type !== "invoice.paid") return;
		expect(queued.data.payment_lines).toEqual([]);
	});

	test("resolveEmailJobPaymentLines backfills missing payment_lines and avoids re-querying when already populated", async () => {
		const findIntents = vi.fn(async () => [failed, paid]);
		const findAttempts = vi.fn(async () => paidAttemptMap());
		const deps = {
			context: { networkDirectory: readNetworkDirectory() },
			internalAdapter: {
				findPaymentIntentsByInvoice: findIntents,
				findLatestPaymentAttempts: findAttempts,
			},
		};

		const legacyJob: EmailJobData = {
			type: "invoice.paid",
			to: "amina@example.test",
			customer_id: invoice.customer_id,
			data: {
				invoice_id: invoice.id,
				invoice_number: "INV-000042",
				amount_paid: invoice.amount_paid,
				receipt_link: null,
			},
		};
		const backfilled = await resolveEmailJobPaymentLines(deps, legacyJob);
		expect(backfilled.type).toBe("invoice.paid");
		if (backfilled.type === "invoice.paid") {
			expect(backfilled.data.payment_lines).toEqual(["M-PESA SGH7X2K9QZ"]);
		}
		expect(findIntents).toHaveBeenCalledTimes(1);

		findIntents.mockClear();
		const emptyAlreadyPopulated: EmailJobData = {
			...legacyJob,
			data: { ...legacyJob.data, payment_lines: [] },
		};
		const skipped = await resolveEmailJobPaymentLines(
			deps,
			emptyAlreadyPopulated,
		);
		expect(skipped).toBe(emptyAlreadyPopulated);
		expect(findIntents).not.toHaveBeenCalled();

		const unrelatedJob: EmailJobData = {
			type: "invoice.finalized",
			to: "amina@example.test",
			customer_id: invoice.customer_id,
			data: {
				invoice_id: invoice.id,
				invoice_number: "INV-000042",
				amount_due: invoice.total,
			},
		};
		expect(await resolveEmailJobPaymentLines(deps, unrelatedJob)).toBe(
			unrelatedJob,
		);
		expect(findIntents).not.toHaveBeenCalled();
	});

	test("the receipt email names the address a USDC payment on Polygon was sent to", async () => {
		const recipient = "0x8ba1f109551bD432803012645Ac136ddd64DBA72";
		const hash = `0x${"ab".repeat(32)}`;
		const usdcIntent: PaymentIntentResponse = {
			...paid,
			amount: 1_035,
			currency: "USD",
		};
		const job: EmailJobData = {
			type: "invoice.paid",
			to: "amina@example.test",
			customer_id: invoice.customer_id,
			data: {
				invoice_id: invoice.id,
				invoice_number: "INV-000042",
				amount_paid: 1_035,
				currency: "USD",
				receipt_link: null,
			},
		};
		const resolved = await resolveEmailJobPaymentLines(
			{
				context: {
					networkDirectory: [
						{ id: "polygon", name: "Polygon", provider: "EVM" },
					],
				},
				internalAdapter: {
					findPaymentIntentsByInvoice: async () => [usdcIntent],
					findLatestPaymentAttempts: async () =>
						new Map([
							[
								usdcIntent.id,
								partialFake<PaymentAttemptRecord>({
									status: "SUCCEEDED",
									provider: "EVM",
									network: "polygon",
									raw: { transaction: hash },
									next_action: {
										type: "send_transfer",
										network: "polygon",
										asset_id:
											"eip155:137/erc20:0x3c499c542cef5e3811e1192ce70d8cc03d5c3359",
										recipient,
										amount: "10354213",
										payment_uri: null,
										reference: null,
										expires_at: null,
									},
								}),
							],
						]),
				},
			},
			job,
		);
		const email = buildEmailContent(resolved.type, resolved.data, TIME_ZONE);

		expect(email.text).toContain(
			`Paid with Polygon ${hash}, sent to ${recipient}.`,
		);
		expect(email.html).toContain(
			`<p>Paid with Polygon ${hash}, sent to ${recipient}.</p>`,
		);
	});
});

describe("receipt and attempt payment_line and timestamps", () => {
	test("a KES 1,500 M-PESA receipt exposes payment_line.text equal to today's printed line and occurred_at/recorded_at/settled_at", () => {
		const occurredAt = unix("2026-11-02T08:14:55Z");
		const recordedAt = unix("2026-11-02T08:15:00Z");
		const settledAt = unix("2026-11-02T08:15:02Z");
		const receipt = toPaymentReceiptResponse(
			{
				id: "01939f2e-8c1d-7a3b-9d4e-0123456789aa",
				amount: 150_000,
				provider: "DARAJA",
				network: "mpesa",
				provider_transaction_id: "SGH7X2K9QZ",
				payment_reference: "INV-000042",
				payer_first_name: "Amina",
				payer_middle_name: null,
				payer_last_name: "Wanjiru",
				payer_phone_number: "254712345678",
				normalized_payer_phone_number: "254712345678",
				payer_is_masked: false,
				payer_type: "phone",
				payer_identifier: "254712345678",
				matched_invoice_id: "01939f2e-8c1d-7a3b-9d4e-0123456789ab",
				payment_intent_id: "01939f2e-8c1d-7a3b-9d4e-0123456789ae",
				raw: {},
				occurred_at: occurredAt,
				settled_at: settledAt,
				created_at: recordedAt,
			},
			{
				fundsBalance: false,
				customerId: "01939f2e-8c1d-7a3b-9d4e-0123456789ac",
			},
		);

		expect(receipt.payment_line).toEqual({
			text: "M-PESA SGH7X2K9QZ",
			explorer_url: null,
		});
		expect(receipt.occurred_at).toBe(occurredAt);
		expect(receipt.recorded_at).toBe(recordedAt);
		expect(receipt.settled_at).toBe(settledAt);
	});

	test("paymentAttemptResponse populates payment_line on settled attempts and null while pending", () => {
		const baseAttempt = partialFake<PaymentAttemptRecord>({
			id: "pat_01939f2e-8c1d-7a3b-9d4e-0123456789b1",
			payment_intent_id: paid.id,
			provider: "DARAJA",
			network: "mpesa",
			flow: "PUSH_PROMPT",
			status: "SUCCEEDED",
			amount: 150_000,
			currency: "KES",
			asset_id: "KES",
			asset_symbol: "KES",
			asset_decimals: 2,
			asset_amount: 150_000n,
			payer_type: "phone",
			payer_identifier: "+254712345678",
			next_action: null,
			last_error: null,
			raw: { provider_receipt_number: "SGH7X2K9QZ" },
			receipt_id: null,
			expires_at: null,
			created_at: new Date("2026-11-02T08:15:00Z"),
			updated_at: new Date("2026-11-02T08:15:02Z"),
		});

		const settled = paymentAttemptResponse(baseAttempt);
		expect(settled.payment_line).toEqual({
			text: "M-PESA SGH7X2K9QZ",
			explorer_url: null,
		});

		const pending = paymentAttemptResponse({
			...baseAttempt,
			status: "PENDING",
			raw: null,
		});
		expect(pending.payment_line).toBeNull();
	});

	test("formats explorer_url for networks with an https explorer template and rejects unsafe schemes", () => {
		const line = paymentLineForReceipt(
			{
				provider: "STABLECOIN",
				network: "base",
				provider_transaction_id: "0xabc123",
			},
			{
				networkMeta: () => ({
					name: "Base",
					explorerTxTemplate: "https://basescan.org/tx/{tx}",
				}),
			},
		);
		expect(line).toEqual({
			text: "Base 0xabc123",
			explorer_url: "https://basescan.org/tx/0xabc123",
		});

		const unsafe = paymentLineForAttempt(
			partialFake<PaymentAttemptRecord>({
				status: "SUCCEEDED",
				provider: "STABLECOIN",
				network: "base",
				raw: { transaction: "0xabc123" },
			}),
			{
				networkMeta: () => ({
					name: "Base",
					explorerTxTemplate: "javascript:alert({tx})",
				}),
			},
		);
		expect(unsafe).toEqual({
			text: "Base 0xabc123",
			explorer_url: null,
		});
	});

	test("paymentLineForAttempt trims whitespace references and falls back to provider_reference only on UNSOLICITED attempts", () => {
		expect(
			paymentLineForAttempt(
				partialFake<PaymentAttemptRecord>({
					status: "SUCCEEDED",
					provider: "DARAJA",
					network: "mpesa",
					flow: "PUSH_PROMPT",
					provider_reference: "ws_CO_should_not_print",
					raw: { provider_receipt_number: "  SGH7X2K9QZ  " },
				}),
			),
		).toEqual({
			text: "M-PESA SGH7X2K9QZ",
			explorer_url: null,
		});

		expect(
			paymentLineForAttempt(
				partialFake<PaymentAttemptRecord>({
					status: "SUCCEEDED",
					provider: "DARAJA",
					network: "mpesa",
					flow: "PUSH_PROMPT",
					provider_reference: "ws_CO_should_not_print",
					raw: { provider_receipt_number: "   " },
				}),
			),
		).toEqual({
			text: "M-PESA",
			explorer_url: null,
		});

		expect(
			paymentLineForAttempt(
				partialFake<PaymentAttemptRecord>({
					status: "SUCCEEDED",
					provider: "DARAJA",
					network: "mpesa",
					flow: "UNSOLICITED",
					provider_reference: "  C2B998877  ",
					raw: { payment_receipt_id: "pr_1" },
				}),
			),
		).toEqual({
			text: "M-PESA C2B998877",
			explorer_url: null,
		});
	});

	test("paymentIntentResponse and announceLinkedPaymentReceipt thread networkMeta for custom network names and explorer_url", async () => {
		const customRegistry: PaymentErrorRegistry = {
			errorWording: () => undefined,
			networkMeta: (provider, network) =>
				provider === "STABLECOIN" && network === "base"
					? {
							name: "Base USDC",
							explorerTxTemplate: "https://basescan.org/tx/{tx}",
						}
					: null,
		};
		const settledAttempt = partialFake<PaymentAttemptRecord>({
			id: "pat_01939f2e-8c1d-7a3b-9d4e-0123456789b2",
			payment_intent_id: paid.id,
			provider: "STABLECOIN",
			network: "base",
			flow: "PAYER_TRANSFER",
			status: "SUCCEEDED",
			amount: 5_000,
			currency: "USD",
			asset_id: "usdc",
			asset_symbol: "USDC",
			asset_decimals: 6,
			asset_amount: 50_000_000n,
			payer_type: "address",
			payer_identifier: "0x1111",
			next_action: null,
			last_error: null,
			raw: { receipt: "0xhash99:0", transaction: "0xhash99" },
			receipt_id: "pr_1",
			expires_at: null,
			created_at: new Date("2026-11-02T08:15:00Z"),
			updated_at: new Date("2026-11-02T08:15:02Z"),
		});
		const intentRow = partialFake<DbPaymentIntent>({
			id: "01939f2e-8c1d-7a3b-9d4e-0123456789ae",
			amount: 5_000,
			amount_received: 5_000,
			currency: "USD",
			customer_id: "01939f2e-8c1d-7a3b-9d4e-0123456789ac",
			status: "SUCCEEDED",
			subscription_id: null,
			invoice_id: null,
			idempotency_key: null,
			description: null,
			metadata: {},
			completed_at: new Date("2026-11-02T08:15:02Z"),
			canceled_at: null,
			created_at: new Date("2026-11-02T08:15:00Z"),
			updated_at: new Date("2026-11-02T08:15:02Z"),
			test_clock_id: null,
		});
		const intentView = paymentIntentResponse(
			intentRow,
			settledAttempt,
			undefined,
			null,
			customRegistry,
		);
		expect(intentView.latest_attempt?.payment_line).toEqual({
			text: "Base USDC 0xhash99:0",
			explorer_url: "https://basescan.org/tx/0xhash99",
		});

		const emitted: Array<Parameters<InternalAdapter["createEvent"]>[0]> = [];
		const linkedEvent = await announceLinkedPaymentReceipt(
			{
				internalAdapter: partialFake<InternalAdapter>({
					findEventByIdempotencyKey: async (key) =>
						key.includes("unmatched")
							? partialFake<EventResponse>({ id: "evt_unmatched" })
							: null,
					findPaymentIntentById: async () => paid,
					findWebhookDeliveriesByEvent: async () => [],
					createEvent: async (input) => {
						emitted.push(input);
						return partialFake<EventResponse>({ id: "evt_linked" });
					},
				}),
				internalQueues: undefined,
				paymentRegistry: customRegistry,
			},
			partialFake<PaymentReceiptRecord>({
				id: "01939f2e-8c1d-7a3b-9d4e-0123456789c1",
				amount: 5_000,
				provider: "STABLECOIN",
				network: "base",
				provider_transaction_id: "0xhash99:0",
				payment_reference: "INV-99",
				payer_first_name: null,
				payer_middle_name: null,
				payer_last_name: null,
				payer_phone_number: "",
				normalized_payer_phone_number: null,
				payer_is_masked: false,
				payer_type: "address",
				payer_identifier: "0x1111",
				matched_invoice_id: null,
				payment_intent_id: paid.id,
				raw: { transaction: "0xhash99" },
				occurred_at: unix("2026-11-02T08:15:00Z"),
				settled_at: unix("2026-11-02T08:15:02Z"),
				created_at: unix("2026-11-02T08:15:01Z"),
			}),
			{ apiVersion: "2026-11-26" },
		);
		expect(linkedEvent?.id).toBe("evt_linked");
		expect(emitted).toHaveLength(1);
		expect(emitted[0]?.data).toMatchObject({
			payment_receipt: {
				payment_line: {
					text: "Base USDC 0xhash99:0",
					explorer_url: "https://basescan.org/tx/0xhash99",
				},
			},
		});
	});
});
