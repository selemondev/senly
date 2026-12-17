import { CreditNoteReason } from "@senly/shared";
import { describe, expect, test, vi } from "vitest";

import { enqueueCreditNoteEmail } from "@/core/credit-notes/email";
import { buildEmailContent } from "@/core/queue/workers/worker.config";
import type { CreditNoteResponse, InvoiceResponse } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import type { EmailJobData } from "@/core/types/queues.interface";
import { partialFake } from "@/test-support/partial-fake";

const invoice = partialFake<InvoiceResponse>({
	id: "in_01939f2e-8c1d-7a3b-9d4e-0123456789ab",
	number: "INV-000042",
});

const creditNote = partialFake<CreditNoteResponse>({
	id: "cn_01939f2e-8c1d-7a3b-9d4e-0123456789ef",
	number: "CN-000001",
	customer_id: "cus_01939f2e-8c1d-7a3b-9d4e-0123456789cd",
	amount: 58_000,
	reason: CreditNoteReason.PRODUCT_UNSATISFACTORY,
});

const setup = (options?: {
	invoices?: SenlyOptions["invoices"];
	customerEmail?: string | null;
	baseURL?: string | null;
}) => {
	const add = vi.fn(
		async (
			_name: string,
			_data: EmailJobData,
			_opts?: { jobId?: string },
		) => ({}),
	);
	const context = partialFake<PaymentContext>({
		options: { invoices: options?.invoices },
		baseURL:
			options?.baseURL === undefined
				? "https://pay.example.test"
				: (options.baseURL ?? undefined),
		internalQueues: { email: { add } },
		internalAdapter: {
			findCustomerById: vi.fn().mockResolvedValue({
				email:
					options?.customerEmail === undefined
						? "mama@example.test"
						: options.customerEmail,
			}),
			ensureInvoicePaymentToken: vi.fn().mockResolvedValue("tok_abc"),
		},
	});
	return { add, context };
};

describe("enqueueCreditNoteEmail", () => {
	test("queues the amount, reason and a PDF link on the invoice payment token", async () => {
		const { add, context } = setup();

		await enqueueCreditNoteEmail(context, creditNote, invoice);

		expect(add).toHaveBeenCalledOnce();
		const call = add.mock.calls[0];
		expect(call).toBeDefined();
		if (!call) return;
		const [name, data, opts] = call;
		expect(name).toBe("email:credit_note.issued");
		expect(data).toMatchObject({
			type: "credit_note.issued",
			to: "mama@example.test",
			data: {
				credit_note_number: "CN-000001",
				invoice_number: "INV-000042",
				amount: 58_000,
				reason: "PRODUCT_UNSATISFACTORY",
				pdf_link: `https://pay.example.test/pay/tok_abc/credit_notes/${creditNote.id}/pdf`,
			},
		});
		expect(opts?.jobId).toBe(`email-credit_note.issued-${creditNote.id}`);
	});

	test("sends nothing when invoices.creditNoteEmail is false", async () => {
		const { add, context } = setup({ invoices: { creditNoteEmail: false } });

		await enqueueCreditNoteEmail(context, creditNote, invoice);

		expect(add).not.toHaveBeenCalled();
	});

	test("sends nothing to a customer without an email address", async () => {
		const { add, context } = setup({ customerEmail: null });

		await enqueueCreditNoteEmail(context, creditNote, invoice);

		expect(add).not.toHaveBeenCalled();
	});

	test("queues the email without a link when the app has no baseURL", async () => {
		const { add, context } = setup({ baseURL: null });

		await enqueueCreditNoteEmail(context, creditNote, invoice);

		expect(add.mock.calls[0]?.[1]).toMatchObject({ data: { pdf_link: null } });
	});
});

describe("credit_note.issued email", () => {
	const data = {
		credit_note_id: creditNote.id,
		credit_note_number: "CN-000001",
		invoice_number: "INV-000042",
		amount: 58_000,
		reason: CreditNoteReason.PRODUCT_UNSATISFACTORY,
		pdf_link: "https://pay.example.test/pay/tok_abc/credit_notes/cn_1/pdf",
	};

	test("names the amount, the invoice, the reason and the PDF link", () => {
		const content = buildEmailContent(
			"credit_note.issued",
			data,
			"Africa/Nairobi",
		);

		expect(content.subject).toBe("Credit note CN-000001 for KES 580.00");
		expect(content.text).toBe(
			[
				"Credit note CN-000001 credits KES 580.00 against invoice #INV-000042.",
				"Reason: Product unsatisfactory.",
				`Credit note: ${data.pdf_link}`,
			].join("\n"),
		);
		expect(content.html).toContain(`<a href="${data.pdf_link}">`);
	});

	test("omits the link when the PDF link is null", () => {
		const content = buildEmailContent(
			"credit_note.issued",
			{ ...data, pdf_link: null },
			"Africa/Nairobi",
		);

		expect(content.text).not.toContain("http");
		expect(content.html).not.toContain("<a ");
	});
});
