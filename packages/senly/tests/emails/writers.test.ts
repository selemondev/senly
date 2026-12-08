import { describe, expect, test } from "vitest";

import {
	EmailWriterOutputError,
	writeEmailContent,
} from "@/core/emails/writers";
import type { EmailJobData } from "@/core/types/queues.interface";

const defaults = {
	subject: "Invoice #INV-1 — KES 1,200.00 due",
	html: "<p>default</p>",
	text: "default",
};

const invoice: EmailJobData = {
	type: "invoice.finalized",
	to: "mama@example.test",
	customer_id: "cus_1",
	data: {
		invoice_id: "in_1",
		invoice_number: "INV-1",
		amount_due: 120_000,
		due_date: 1_900_000_000,
	},
};

describe("writeEmailContent", () => {
	test("keeps the default text when no writer is set for the type", async () => {
		expect(await writeEmailContent(undefined, invoice, "UTC", defaults)).toBe(
			defaults,
		);
		expect(
			await writeEmailContent(
				{ "invoice.paid": () => defaults },
				invoice,
				"UTC",
				defaults,
			),
		).toBe(defaults);
	});

	test("uses the writer output and hands it the amount and due date of an invoice email", async () => {
		const seen: unknown[] = [];
		const content = await writeEmailContent(
			{
				"invoice.finalized": (data, context) => {
					seen.push(data, context);
					return {
						subject: `Ankara ${data.invoice_number}`,
						html: `<p>Kiasi: ${data.amount_due}</p>`,
						text: `Kiasi: ${data.amount_due}`,
					};
				},
			},
			invoice,
			"Africa/Nairobi",
			defaults,
		);
		expect(content).toEqual({
			subject: "Ankara INV-1",
			html: "<p>Kiasi: 120000</p>",
			text: "Kiasi: 120000",
		});
		expect(seen[0]).toMatchObject({
			amount_due: 120_000,
			due_date: 1_900_000_000,
		});
		expect(seen[1]).toEqual({
			customerId: "cus_1",
			to: "mama@example.test",
			timeZone: "Africa/Nairobi",
			defaults,
		});
	});

	test("accepts an async writer", async () => {
		const content = await writeEmailContent(
			{ "invoice.finalized": async () => ({ ...defaults, subject: "Habari" }) },
			invoice,
			"UTC",
			defaults,
		);
		expect(content.subject).toBe("Habari");
	});

	test("passes the configured brand into the writer context", async () => {
		const brand = {
			name: "Acme Ltd",
			logoUrl: "https://acme.test/logo.png",
			supportEmail: "support@acme.test",
		};
		let receivedBrand: unknown;
		await writeEmailContent(
			{
				"invoice.finalized": (_data, context) => {
					receivedBrand = context.brand;
					return defaults;
				},
			},
			invoice,
			"Africa/Nairobi",
			defaults,
			brand,
		);
		expect(receivedBrand).toEqual(brand);
	});

	test("rejects a writer result with an empty field", async () => {
		await expect(
			writeEmailContent(
				{ "invoice.finalized": () => ({ ...defaults, html: " " }) },
				invoice,
				"UTC",
				defaults,
			),
		).rejects.toThrow(EmailWriterOutputError);
	});
});
