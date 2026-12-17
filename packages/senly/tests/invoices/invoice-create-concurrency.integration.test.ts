import { Currency } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
	billingAppUnavailable,
	startBillingApp,
	type BillingApp,
} from "../discounts/billing-app";

type Invoice = { id: string };
type Answer = { id?: string; error?: { code: string } };

const describeLive =
	billingAppUnavailable() === null ? describe : describe.skip;

describeLive("invoice create sent at once with one key (PostgreSQL)", () => {
	let app: BillingApp;

	beforeAll(async () => {
		app = await startBillingApp("pg");
	}, 300_000);

	afterAll(async () => {
		await app?.teardown();
	}, 120_000);

	it("10 simultaneous creates with one key and body make one invoice, and each answer is 201 with its id or 409 IDEMPOTENCY_IN_PROGRESS", async () => {
		const customer = await app.request<{ id: string }>("POST", "/customers", {
			email: `concurrent-${crypto.randomUUID().slice(0, 8)}@example.com`,
			first_name: "Akinyi",
			phone_number: "+254799000101",
		});
		expect(customer.status, JSON.stringify(customer.json)).toBe(201);
		const key = crypto.randomUUID();
		const body = {
			customer_id: customer.json.id,
			collection_method: "SEND_INVOICE",
			currency: Currency.KES,
			days_until_due: 7,
		};

		const answers = await Promise.all(
			Array.from({ length: 10 }, () =>
				app.request<Answer>("POST", "/invoices", body, key),
			),
		);
		const listed = await app.request<{ data: Invoice[] }>(
			"GET",
			`/invoices?customer_id=${customer.json.id}&limit=100`,
		);
		const [invoice] = listed.json.data;

		expect(listed.json.data).toHaveLength(1);
		for (const answer of answers) {
			const outcome =
				answer.status === 201
					? { status: 201, id: answer.json.id }
					: { status: answer.status, code: answer.json.error?.code };
			expect([
				{ status: 201, id: invoice?.id },
				{ status: 409, code: "IDEMPOTENCY_IN_PROGRESS" },
			]).toContainEqual(outcome);
		}
		expect(answers.some((answer) => answer.status === 201)).toBe(true);
	}, 180_000);
});
