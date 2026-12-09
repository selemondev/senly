import { InvoiceStatus } from "@senly/shared";
import { describe, expect, test, vi } from "vitest";

import {
	enqueueInvoiceResendEmail,
	requireResendableInvoice,
} from "@/core/invoices/resend-email";
import type { InvoiceResponse } from "@/core/schemas";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type {
	EmailJobData,
	InternalQueues,
} from "@/core/types/queues.interface";
import { partialFake } from "@/test-support/partial-fake";

const invoice = (overrides: Partial<InvoiceResponse>) =>
	partialFake<InvoiceResponse>({
		id: "in_01939f2e-8c1d-7a3b-9d4e-0123456789ab",
		customer_id: "cus_01939f2e-8c1d-7a3b-9d4e-0123456789cd",
		status: InvoiceStatus.OPEN,
		number: "INV-000042",
		amount_due: 58_000,
		due_date: 1_900_000_000,
		...overrides,
	});

const setup = (options?: { baseURL?: string | null; email?: boolean }) => {
	const add = vi.fn().mockResolvedValue({});
	const queues = partialFake<InternalQueues>({
		email: options?.email === false ? undefined : { add },
	});
	const internalAdapter = partialFake<InternalAdapter>({
		findCustomerById: vi.fn().mockResolvedValue({ email: "mama@example.test" }),
		ensureInvoicePaymentToken: vi.fn().mockResolvedValue("tok_abc"),
	});
	const context = partialFake<PaymentContext>({
		baseURL:
			options?.baseURL === undefined
				? "https://pay.example.test"
				: (options.baseURL ?? undefined),
	});
	return { add, queues, internalAdapter, context };
};

describe("requireResendableInvoice", () => {
	test("accepts an OPEN invoice", () => {
		expect(() =>
			requireResendableInvoice(invoice({ status: InvoiceStatus.OPEN })),
		).not.toThrow();
	});

	test.each([
		[InvoiceStatus.DRAFT, "INVOICE_NOT_FINALIZED"],
		[InvoiceStatus.PAID, "INVOICE_ALREADY_PAID"],
		[InvoiceStatus.VOID, "INVOICE_NOT_OPEN"],
		[InvoiceStatus.UNCOLLECTIBLE, "INVOICE_NOT_OPEN"],
	])("refuses a %s invoice with %s", (status, code) => {
		expect(() => requireResendableInvoice(invoice({ status }))).toThrow(
			expect.objectContaining({ errorCode: code, statusCode: 409 }),
		);
	});
});

describe("enqueueInvoiceResendEmail", () => {
	test("queues the invoice email under the given job id with the payment link, amount and due date", async () => {
		const { add, queues, internalAdapter, context } = setup();
		await enqueueInvoiceResendEmail(
			context,
			internalAdapter,
			queues,
			invoice({}),
			"email-invoice-sent-42",
		);
		expect(add).toHaveBeenCalledOnce();
		// SAFETY: enqueueEmail calls queue.add(name, job data, job options) with these shapes.
		const [name, data, opts] = add.mock.calls[0] as [
			string,
			EmailJobData,
			{ jobId: string },
		];
		expect(name).toBe("email:invoice.finalized");
		expect(opts.jobId).toBe("email-invoice-sent-42");
		expect(data).toMatchObject({
			type: "invoice.finalized",
			to: "mama@example.test",
			data: {
				invoice_number: "INV-000042",
				amount_due: 58_000,
				due_date: 1_900_000_000,
			},
		});
		expect(JSON.stringify(data)).toContain("tok_abc");
	});

	test("turns a queue failure into 503 SERVICE_UNAVAILABLE so the same key can retry", async () => {
		const { add, queues, internalAdapter, context } = setup();
		add.mockRejectedValueOnce(new Error("Connection is closed."));
		await expect(
			enqueueInvoiceResendEmail(
				context,
				internalAdapter,
				queues,
				invoice({}),
				"email-invoice-sent-42",
			),
		).rejects.toMatchObject({
			errorCode: "SERVICE_UNAVAILABLE",
			statusCode: 503,
		});
	});

	test("refuses when no email adapter is configured", async () => {
		const { queues, internalAdapter, context } = setup({ email: false });
		await expect(
			enqueueInvoiceResendEmail(
				context,
				internalAdapter,
				queues,
				invoice({}),
				"email-invoice-sent-42",
			),
		).rejects.toMatchObject({ errorCode: "SERVICE_UNAVAILABLE" });
	});

	test("refuses when there is no baseURL for the payment link", async () => {
		const { add, queues, internalAdapter, context } = setup({ baseURL: null });
		await expect(
			enqueueInvoiceResendEmail(
				context,
				internalAdapter,
				queues,
				invoice({}),
				"email-invoice-sent-42",
			),
		).rejects.toMatchObject({ errorCode: "SERVICE_UNAVAILABLE" });
		expect(add).not.toHaveBeenCalled();
	});
});
