import { CreditNoteReason, Currency } from "@senly/shared";
import { describe, expect, test } from "vitest";

import {
	type EmailData,
	type EmailWriter,
	type EmailWriters,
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

describe("customer notification methods", () => {
	test("prefers a camelCase method and preserves the email context and default currency", async () => {
		const brand = { name: "Acme" };
		const invoiceFinalized: EmailWriter<"invoiceFinalized"> = async (
			{ customer, invoice }: EmailData<"invoiceFinalized">,
			context,
		) => {
			expect(customer).toEqual({ id: "cus_1" });
			expect(invoice).toMatchObject({
				id: "in_1",
				number: "INV-1",
				amountDue: { amount: 120_000, currency: "KES" },
				dueDate: 1_900_000_000,
			});
			expect(context).toEqual({
				customerId: "cus_1",
				to: "mama@example.test",
				timeZone: "Africa/Nairobi",
				defaults,
				brand,
			});
			return { ...context.defaults, subject: invoice.number };
		};
		const result = await writeEmailContent(
			{
				invoiceFinalized,
				"invoice.finalized": () => {
					throw new Error("An event cannot run both writers");
				},
			},
			invoice,
			"Africa/Nairobi",
			defaults,
			brand,
		);
		expect(result).toEqual({ ...defaults, subject: "INV-1" });
	});

	test("rejects invalid output without silently switching to the legacy writer", async () => {
		await expect(
			writeEmailContent(
				{
					invoiceFinalized: () => ({ ...defaults, text: " " }),
					"invoice.finalized": () => defaults,
				},
				invoice,
				"UTC",
				defaults,
			),
		).rejects.toThrow(EmailWriterOutputError);
	});

	test("a units threshold can have no limit or meter name", async () => {
		const result = await writeEmailContent(
			{
				usageAlertThresholdReached({
					meter,
					usage,
					limit,
					threshold,
					blocked,
				}) {
					expect(limit).toBeNull();
					expect(blocked).toBe(false);
					return {
						...defaults,
						text: `${meter.name}: ${usage} units passed ${threshold.value}`,
					};
				},
			},
			{
				...invoice,
				type: "usage_alert.threshold_reached",
				data: {
					meter_name: null,
					usage: 125,
					limit: null,
					threshold: { type: "UNITS", value: 100 },
					blocked: false,
				},
			},
			"UTC",
			defaults,
		);
		expect(result.text).toBe("Metered usage: 125 units passed 100");
	});

	test("groups each billing event into its own method input without changing currency or timestamps", async () => {
		const due = {
			invoice_id: "in_7",
			invoice_number: "INV-7",
			amount_due: 5400,
			currency: Currency.USD,
			payment_link: "https://example.test/pay",
		};
		const subscription = { subscription_id: "sub_2" };
		const retry = {
			...due,
			attempt: 2,
			max_attempts: 3,
			next_attempt_at: 300,
			time_zone: "UTC",
		};
		const recipient = { customer_id: "cus_1", to: "a@example.test" };
		const content = (text: string) => ({ ...defaults, text });
		const writers: EmailWriters = {
			invoiceReminder({ invoice, stage }) {
				return content(
					`${stage} ${invoice.amountDue.currency} ${invoice.amountDue.amount} ${invoice.amountPaid.amount}`,
				);
			},
			invoicePaid({ invoice }) {
				return content(
					`${invoice.number} ${invoice.amountPaid.currency} ${invoice.amountPaid.amount} ${invoice.receiptLink}`,
				);
			},
			invoicePaymentFailed({ invoice, subscription, errorCode, retryClass }) {
				return content(
					`${invoice.id} ${subscription.id} ${errorCode} ${retryClass}`,
				);
			},
			invoicePaymentRetryUpcoming({
				invoice,
				attempt,
				nextAttemptAt,
				autoCharge,
			}) {
				return content(
					`${invoice.paymentLink} ${attempt} ${nextAttemptAt} ${autoCharge}`,
				);
			},
			invoiceUpcoming({ subscription, invoice }) {
				return content(
					`${subscription.id} ${subscription.renewsAt} ${invoice.amountDue.currency}`,
				);
			},
			creditNoteIssued({ creditNote, invoice }) {
				return content(
					`${creditNote.number} ${invoice.number} ${creditNote.amount.currency} ${creditNote.amount.amount}`,
				);
			},
			subscriptionUnpaid({ subscription, invoice, maxAttempts }) {
				return content(`${subscription.id} ${invoice.number} ${maxAttempts}`);
			},
			subscriptionTrialEnding({ subscription }) {
				return content(
					`${subscription.id} ${subscription.trialEnd} ${subscription.amountDue?.amount}`,
				);
			},
			subscriptionCancelScheduled({ subscription }) {
				return content(`${subscription.id} ${subscription.cancelAt}`);
			},
			subscriptionCanceled({ subscription }) {
				return content(`${subscription.id} ${subscription.reason}`);
			},
			benefitsReady({ portalLink }) {
				return content(portalLink);
			},
		};
		const examples: [EmailJobData, string][] = [
			[
				{
					...recipient,
					type: "invoice.reminder",
					data: { ...due, due_date: 270, amount_paid: 230, stage: "overdue" },
				},
				"overdue USD 5400 230",
			],
			[
				{
					...recipient,
					type: "invoice.paid",
					data: {
						invoice_id: "in_7",
						invoice_number: "INV-7",
						currency: Currency.USD,
						amount_paid: 123,
						receipt_link: "https://example.test/r",
					},
				},
				"INV-7 USD 123 https://example.test/r",
			],
			[
				{
					...recipient,
					type: "invoice.payment_failed",
					data: {
						...retry,
						...subscription,
						error_code: "card_declined",
						retry_class: "declined",
						episode_end: 400,
					},
				},
				"in_7 sub_2 card_declined declined",
			],
			[
				{
					...recipient,
					type: "invoice.payment_retry_upcoming",
					data: { ...retry, auto_charge: false, final_attempt: false },
				},
				"https://example.test/pay 2 300 false",
			],
			[
				{
					...recipient,
					type: "invoice.upcoming",
					data: {
						...subscription,
						amount_due: 5400,
						currency: Currency.USD,
						time_zone: "UTC",
						renews_at: 222,
					},
				},
				"sub_2 222 USD",
			],
			[
				{
					...recipient,
					type: "credit_note.issued",
					data: {
						credit_note_id: "cn_1",
						credit_note_number: "CN-1",
						invoice_number: "INV-7",
						amount: 900,
						currency: Currency.USD,
						reason: CreditNoteReason.OTHER,
						pdf_link: null,
					},
				},
				"CN-1 INV-7 USD 900",
			],
			[
				{
					...recipient,
					type: "subscription.unpaid",
					data: { ...due, ...subscription, max_attempts: 3 },
				},
				"sub_2 INV-7 3",
			],
			[
				{
					...recipient,
					type: "subscription.trial_ending",
					data: {
						...subscription,
						time_zone: "UTC",
						trial_end: 198,
						amount_due: 0,
						currency: Currency.USD,
					},
				},
				"sub_2 198 0",
			],
			[
				{
					...recipient,
					type: "subscription.cancel_scheduled",
					data: { ...subscription, time_zone: "UTC", cancel_at: 209 },
				},
				"sub_2 209",
			],
			[
				{
					...recipient,
					type: "subscription.canceled",
					data: { ...subscription, reason: "requested" },
				},
				"sub_2 requested",
			],
			[
				{
					...recipient,
					type: "benefits.ready",
					data: { portal_link: "https://example.test/benefits" },
				},
				"https://example.test/benefits",
			],
		];
		for (const [job, expected] of examples) {
			const result = await writeEmailContent(writers, job, "UTC", defaults);
			expect(result.text).toBe(expected);
		}
	});
});
