import { Currency } from "@senly/shared";
import { expect, test } from "vitest";

import type { SmsJobData } from "@/core/sms/sender";
import { writeSmsContent, SmsWriterOutputError } from "@/core/sms/writers";

const job: SmsJobData = {
	type: "usage_alert.threshold_reached",
	to: "+254708500001",
	customer_id: "cus_notifications",
	data: {
		meter_name: "Requests",
		usage: 80,
		limit: 100,
		threshold: { type: "PERCENT", value: 80 },
		blocked: false,
	},
};
test("an async SMS writer receives the threshold, recipient and default text", async () => {
	const rendered = await writeSmsContent(
		{
			async usageAlertThresholdReached(
				{ customer, meter, usage, threshold },
				{ defaults, to, timeZone, customerId },
			) {
				expect(customer.id).toBe(customerId);
				expect(customerId).toBe(job.customer_id);
				expect(to).toBe(job.to);
				expect(timeZone).toBe("Africa/Nairobi");
				expect([meter.name, usage, threshold.value]).toEqual([
					"Requests",
					80,
					80,
				]);
				return "Acme " + defaults.text;
			},
		},
		job,
		"Africa/Nairobi",
	);
	expect(rendered).toBe("Acme Requests: 80 of 100 units used.");
});
test("SMS defaults support a missing limit and a blocked meter", async () => {
	expect(
		await writeSmsContent(
			{},
			{
				...job,
				data: {
					...job.data,
					limit: null,
					meter_name: null,
					threshold: { type: "UNITS", value: 80 },
				},
			},
			"UTC",
		),
	).toBe("Metered usage: 80 units used.");
	expect(
		await writeSmsContent(
			undefined,
			{ ...job, data: { ...job.data, usage: 101, blocked: true } },
			"UTC",
		),
	).toContain("blocked");
});
test("a single usage record crossing two thresholds identifies each one", async () => {
	const messages = await Promise.all(
		[50, 80].map((value) =>
			writeSmsContent(
				undefined,
				{
					...job,
					data: {
						...job.data,
						multiple_thresholds: true,
						threshold: { type: "PERCENT", value },
					},
				},
				"UTC",
			),
		),
	);
	expect(messages).toEqual([
		"Requests reached 50%: 80 of 100 units used.",
		"Requests reached 80%: 80 of 100 units used.",
	]);
});
test("the default receipt respects the invoice currency", async () => {
	const text = await writeSmsContent(
		undefined,
		{
			...job,
			type: "invoice.paid",
			data: {
				invoice_id: "in_test",
				invoice_number: "INV-1",
				amount_paid: 5300,
				currency: Currency.USD,
				receipt_link: null,
			},
		},
		"UTC",
	);
	expect(text).toContain("INV-1");
	expect(text).toContain("USD 53.00");
});
test("only an explicit null skips delivery", async () => {
	expect(
		await writeSmsContent(
			{ usageAlertThresholdReached: async () => null },
			job,
			"UTC",
		),
	).toBeNull();
	for (const value of ["", "  ", undefined]) {
		const writer = () => value;
		await expect(
			// @ts-expect-error A JavaScript writer can forget its return value.
			writeSmsContent({ usageAlertThresholdReached: writer }, job, "UTC"),
		).rejects.toBeInstanceOf(SmsWriterOutputError);
	}
});
