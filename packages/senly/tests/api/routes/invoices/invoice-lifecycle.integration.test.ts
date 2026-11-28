import { CollectionMethod, Currency, PaymentIntentStatus } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	finalizeInvoice,
	payInvoice,
	updateInvoice,
} from "@/core/api/routes/invoices/index";
import type { InvoiceResponse } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

type DirectEndpoint = (input: Record<string, unknown>) => Promise<unknown>;

describe.skipIf(skip !== null)("invoice lifecycle (real PostgreSQL)", () => {
	let kit: TestDatabase;
	let context: PaymentContext;
	const invoiceJobs = vi.fn();
	const paymentJobs = vi.fn();

	beforeAll(async () => {
		kit = await createTestDatabase();
		context = {
			options: {
				version: "2026-11-26",
				redis: {
					consumeAll: async (limits: unknown[]) =>
						limits.map(() => ({ admitted: true, reset: 0 })),
				},
			},
			version: "2026-11-26",
			appName: "test",
			secret: "test-instance-secret-0123456789abcdef",
			baseURL: "https://merchant.example.com",
			tunnelURL: "",
			adapter: kit.adapter,
			internalAdapter: kit.internalAdapter,
			internalQueues: {
				invoice: { add: invoiceJobs },
				payment: { add: paymentJobs },
			} as unknown as InternalQueues,
			runtimeEvents: { emit: <T>(value: T) => value },
			requestId: "invoice-lifecycle-test",
			plugins: [],
			pluginEvents: {},
			logger: {
				debug: () => {},
				info: () => {},
				warn: () => {},
				error: () => {},
			},
			paymentRegistry: createTestPaymentRegistry(),
		} as unknown as PaymentContext;
	}, 120_000);

	afterAll(async () => {
		await kit?.teardown();
	});

	beforeEach(() => {
		invoiceJobs.mockReset();
		paymentJobs.mockReset();
	});

	const invoke = async <T>(
		endpoint: unknown,
		input: {
			method: "POST";
			body?: Record<string, unknown>;
			params?: Record<string, string>;
		},
	): Promise<T> => {
		const response = (await (endpoint as DirectEndpoint)({
			...input,
			context,
			request: new Request("https://merchant.example.com", {
				method: input.method,
				headers: { "idempotency-key": crypto.randomUUID() },
			}),
			asResponse: true,
		})) as Response;
		return (await response.json()) as T;
	};

	const finalize = (id: string, body: Record<string, unknown> = {}) =>
		invoke<InvoiceResponse>(finalizeInvoice(rateLimiters), {
			method: "POST",
			params: { id },
			body,
		});

	let seq = 0;
	const seedCustomer = async () => {
		seq += 1;
		return kit.internalAdapter.createCustomer({
			email: `lifecycle-${Date.now()}-${seq}@example.com`,
			first_name: "Akinyi",
			phone_number: `+2547${String(seq).padStart(8, "0")}`,
		});
	};

	const seedDraft = async (
		lines: number[],
		terms: {
			collection_method?: CollectionMethod;
			days_until_due?: number;
		} = {},
	) => {
		const customer = await seedCustomer();
		const invoice = await kit.internalAdapter.createInvoice({
			currency: "KES",
			customer_id: customer.id,
			collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
			...terms,
		});
		for (const [index, unitAmount] of lines.entries()) {
			await kit.internalAdapter.createInvoiceItem({
				invoice_id: invoice.id,
				description: `Line ${index + 1}`,
				quantity: 1,
				unit_amount: unitAmount,
				currency: Currency.KES,
			});
		}
		return { customer, invoice };
	};

	test("finalize keeps auto_advance=false and queues no charge", async () => {
		const { invoice } = await seedDraft([1_000]);

		const finalized = await finalize(invoice.id, { auto_advance: false });

		expect(finalized.status).toBe("OPEN");
		expect(finalized.auto_advance).toBe(false);
		expect(
			(await kit.internalAdapter.findInvoiceById(invoice.id))?.auto_advance,
		).toBe(false);
		expect(invoiceJobs).not.toHaveBeenCalled();
	});

	test("finalizing a CHARGE_AUTOMATICALLY invoice through the API queues its auto-charge", async () => {
		const { invoice } = await seedDraft([1_000]);

		const finalized = await finalize(invoice.id);

		expect(finalized.status).toBe("OPEN");
		expect(finalized.auto_advance).toBe(true);
		expect(invoiceJobs).toHaveBeenCalledTimes(1);
		expect(invoiceJobs).toHaveBeenCalledWith(
			"invoice:auto_charge",
			{ type: "auto_charge", data: { invoice_id: finalized.id } },
			expect.objectContaining({
				deduplication: { id: `inv-ac-${finalized.id}` },
			}),
		);
	});

	test("finalizing a SEND_INVOICE invoice queues no auto-charge", async () => {
		const { invoice } = await seedDraft([1_000], {
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 14,
		});

		const finalized = await finalize(invoice.id);

		expect(finalized.status).toBe("OPEN");
		expect(invoiceJobs).not.toHaveBeenCalled();
	});

	test("a finalized invoice with nothing due is settled, not chased", async () => {
		const { invoice } = await seedDraft([1_000, -1_000], {
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 1,
		});

		const finalized = await finalize(invoice.id);

		expect(finalized).toMatchObject({
			status: "PAID",
			total: 0,
			amount_due: 0,
		});
		expect(finalized.paid_at).not.toBeNull();
		const later = new Date(Date.now() + 365 * 86_400_000);
		const due = await kit.internalAdapter.findInvoicesDue(later);
		const dunning = await kit.internalAdapter.findInvoicesForDunning(
			later,
			1_000,
		);
		expect(due.some((row) => row.id === finalized.id)).toBe(false);
		expect(dunning.some((row) => row.id === finalized.id)).toBe(false);
		expect(invoiceJobs).not.toHaveBeenCalled();
	});

	test("invoice responses list every line the totals include", async () => {
		const { customer, invoice } = await seedDraft(
			Array.from({ length: 101 }, () => 100),
		);

		const found = await kit.internalAdapter.findInvoiceById(invoice.id);
		expect(found?.subtotal).toBe(10_100);
		expect(found?.lines).toHaveLength(101);
		expect(found?.lines.reduce((sum, line) => sum + line.amount, 0)).toBe(
			10_100,
		);

		const listed = await kit.internalAdapter.listInvoices(
			10,
			undefined,
			undefined,
			{
				customer_id: customer.id,
			},
		);
		expect(listed.data[0]?.lines).toHaveLength(101);

		const items = await kit.internalAdapter.findInvoiceItemsByInvoice(
			invoice.id,
		);
		expect(items).toHaveLength(101);

		const finalized = await finalize(invoice.id);
		expect(finalized.lines).toHaveLength(101);
		expect(finalized.lines.reduce((sum, line) => sum + line.amount, 0)).toBe(
			finalized.subtotal,
		);
	}, 60_000);

	test("switching a draft from SEND_INVOICE to CHARGE_AUTOMATICALLY clears its due date", async () => {
		const { invoice } = await seedDraft([1_000], {
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 30,
		});
		expect(invoice.due_date).not.toBeNull();

		const updated = await invoke<InvoiceResponse>(updateInvoice(rateLimiters), {
			method: "POST",
			params: { id: invoice.id },
			body: { collection_method: CollectionMethod.CHARGE_AUTOMATICALLY },
		});

		expect(updated.collection_method).toBe("CHARGE_AUTOMATICALLY");
		expect(updated.due_date).toBeNull();
	});

	test("pay replaces an unconfirmed intent whose amount no longer matches amount_due", async () => {
		const { customer, invoice } = await seedDraft([1_000]);
		const method = await kit.internalAdapter.createPaymentMethod({
			customer_id: customer.id,
			payer: { type: "phone", value: customer.phone_number ?? "+254700000000" },
			provider: "DARAJA",
		});
		await kit.internalAdapter.finalizeInvoice(invoice.id);
		const stale = await kit.internalAdapter.createPaymentIntent({
			amount: 3_000,
			currency: Currency.KES,
			phone_number: customer.phone_number ?? "+254700000000",
			customer_id: customer.id,
			provider: "DARAJA",
			description: "Charge from before a credit",
			invoice_id: invoice.id,
		});
		await kit.internalAdapter.updateInvoice(invoice.id, {
			payment_intent_id: stale.id,
		});
		expect(stale.status).toBe(PaymentIntentStatus.REQUIRES_CONFIRMATION);

		const paid = await invoke<InvoiceResponse>(payInvoice(rateLimiters), {
			method: "POST",
			params: { id: invoice.id },
			body: { payment_method_id: method.id },
		});

		expect(paid.amount_due).toBe(1_000);
		expect(paid.payment_intent_id).not.toBe(stale.id);
		const charged = await kit.internalAdapter.findPaymentIntentById(
			String(paid.payment_intent_id),
		);
		expect(charged).toMatchObject({
			amount: 1_000,
			status: PaymentIntentStatus.PROCESSING,
		});
		expect(
			(await kit.internalAdapter.findPaymentIntentById(stale.id))?.status,
		).toBe(PaymentIntentStatus.CANCELED);
		expect(paymentJobs).toHaveBeenCalledTimes(1);
		const job = paymentJobs.mock.calls[0]?.[1];
		expect(job).toMatchObject({
			type: "attempt_send",
			data: { payment_intent_id: charged?.id },
		});
		expect(
			await kit.internalAdapter.findPaymentAttempt(job.data.attempt_id),
		).toMatchObject({ payment_intent_id: charged?.id, amount: 1_000 });
	});

	test("a number already taken does not fail invoice finalization", async () => {
		const { invoice: firstDraft } = await seedDraft([1_000]);
		const first = await kit.internalAdapter.finalizeInvoice(firstDraft.id);
		await kit.pool.query(
			"update sequences set last_value = last_value - 1 where scope = 'invoice_number' and key = 'INV-'",
		);
		const { invoice: secondDraft } = await seedDraft([1_000]);

		const second = await kit.internalAdapter.finalizeInvoice(secondDraft.id);

		expect(first?.number).toMatch(/^INV-\d{6}$/);
		expect(second?.number).toBe(
			`INV-${String(Number(first!.number!.slice(4)) + 1).padStart(6, "0")}`,
		);
	});
});
