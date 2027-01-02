import { expect, test } from "vitest";

import type { UsageAlertResponse } from "@/core/schemas";
import type { SmsMessage } from "@/core/sms/sender";
import {
	createTestClockApp,
	testClockUnavailable,
	type CustomerResponse,
} from "@/test-support/test-clock-harness";

import { createMeteringKit } from "./kit";

const integration = test.skipIf(testClockUnavailable() !== null);

integration(
	"usage thresholds send email independently and stop pending SMS retries after opt-out",
	async () => {
		const messages: SmsMessage[] = [];
		const emails: string[] = [];
		const resume = Promise.withResolvers<void>();
		const app = await createTestClockApp({
			sms: {
				async send(message) {
					messages.push(message);
					if (messages.length === 2) {
						await resume.promise;
						return { type: "not_sent", retryAfterMs: 10 };
					}
					return { type: "accepted" };
				},
			},
			smsWriters: {
				usageAlertThresholdReached({ meter, usage, limit }) {
					return `Acme ${meter.name}: ${usage} of ${limit} units used.`;
				},
			},
			email: {
				provider: "test",
				async send({ to }) {
					const recipients = [to].flat();
					emails.push(...recipients);
					return { provider: "test", accepted: recipients };
				},
			},
		});
		try {
			const clock = await app.clock();
			const externalId = crypto.randomUUID();
			const customer = await app.request<CustomerResponse>(
				"POST",
				"/customers",
				{
					first_name: "Njeri",
					email: "alerts@example.com",
					phone_number: "+254708500001",
					external_id: externalId,
					test_clock_id: clock.id,
				},
			);
			expect(customer.status, JSON.stringify(customer.json)).toBe(201);
			const meter = await createMeteringKit(app.database).seedMeter();
			const created = await app.request<UsageAlertResponse>(
				"POST",
				"/usage_alerts",
				{
					customer_id: customer.json.id,
					meter_id: meter.id,
					limit: 10,
					thresholds: [
						{ type: "PERCENT", value: 80 },
						{ type: "UNITS", value: 9 },
						{ type: "UNITS", value: 10 },
					],
					channels: ["sms", "email", "sms"],
				},
			);
			expect(created.status, JSON.stringify(created.json)).toBe(201);
			expect(created.json.channels).toEqual(["sms", "email"]);
			const addUsage = async (quantity: number) => {
				const response = await app.request("POST", "/meter_events", {
					external_customer_id: externalId,
					event_name: meter.event_name,
					properties: { quantity },
					idempotency_key: crypto.randomUUID(),
				});
				expect(response.status, JSON.stringify(response.json)).toBe(201);
			};
			await addUsage(8);
			await app.waitFor(
				async () => [messages.length, emails.length],
				(counts) => counts.every((count) => count >= 1),
			);
			await addUsage(1);
			await app.waitFor(
				async () => messages.length,
				(n) => n === 2,
			);
			const updated = await app.request<UsageAlertResponse>(
				"PUT",
				`/usage_alerts/${created.json.id}`,
				{ channels: ["email"] },
			);
			expect(updated.json.channels).toEqual(["email"]);
			resume.resolve();
			const queue = app.context.internalQueues?.sms;
			if (!queue) throw new Error("Missing SMS queue.");
			await app.waitFor(
				() => queue.getCompletedCount(),
				(n) => n >= 2,
			);
			await addUsage(1);
			await app.waitFor(
				async () => emails.length,
				(count) => count >= 3,
			);
			expect(emails).toEqual(Array(3).fill("alerts@example.com"));
			expect(messages).toEqual([
				expect.objectContaining({
					to: "+254708500001",
					text: `Acme ${meter.name}: 8 of 10 units used.`,
					idempotencyKey: expect.any(String),
				}),
				expect.objectContaining({
					text: `Acme ${meter.name}: 9 of 10 units used.`,
				}),
			]);
		} finally {
			resume.resolve();
			await app.teardown();
		}
	},
	120_000,
);

integration(
	"a phone change skips the queued SMS and sends the next threshold to the new number",
	async () => {
		const sent: string[] = [];
		const app = await createTestClockApp({
			sms: {
				async send({ to }) {
					sent.push(to);
					return { type: "accepted" };
				},
			},
		});
		try {
			const externalId = crypto.randomUUID();
			const customer = await app.senly.customers.create({
				first_name: "Njeri",
				email: "changes@example.com",
				phone_number: "+254708500001",
				external_id: externalId,
			});
			const meter = await createMeteringKit(app.database).seedMeter();
			await app.senly.usageAlerts.create({
				customer_id: customer.id,
				meter_id: meter.id,
				limit: 10,
				thresholds: [
					{ type: "UNITS", value: 1 },
					{ type: "UNITS", value: 2 },
				],
				channels: ["sms"],
			});
			const record = () =>
				app.senly.meterEvents.create({
					external_customer_id: externalId,
					event_name: meter.event_name,
					properties: { quantity: 1 },
					idempotency_key: crypto.randomUUID(),
				});
			const queue = app.context.internalQueues?.sms;
			if (!queue) throw new Error("Missing SMS queue.");
			await queue.pause();
			await record();
			expect(await queue.getWaiting()).toHaveLength(1);
			const replacement = "+254717654321";
			await app.senly.customers.update({
				id: customer.id,
				phone_number: replacement,
			});
			await queue.resume();
			await app.waitFor(
				() => queue.getCompletedCount(),
				(n) => n === 1,
			);
			expect(sent).toEqual([]);
			await record();
			await app.waitFor(
				() => queue.getCompletedCount(),
				(n) => n === 2,
			);
			expect(sent).toEqual([replacement]);
		} finally {
			await app.teardown();
		}
	},
	120_000,
);
