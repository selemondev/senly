import { describe, expect, test } from "vitest";

import { stkAccountReference } from "@/core/payments/stk-receipt";

const intent = (id: string, invoiceId: string | null = null) => ({
	id,
	invoice_id: invoiceId,
	subscription_id: null,
});

describe("STK AccountReference", () => {
	test("two payment intents created a minute apart get different references", () => {
		expect(
			stkAccountReference(intent("pi_01923f3a-7c2e-7000-8000-000000000050")),
		).not.toBe(
			stkAccountReference(intent("pi_01923f3a-d901-7000-8000-000000000051")),
		);
	});

	test("two payment intents for one invoice get different references", () => {
		const invoiceId = "in_01923f3a-7c2e-7000-8000-00000000aaaa";
		expect(
			stkAccountReference(
				intent("pi_01923f3a-7c2e-7000-8000-c3a1f0e2d4b6", invoiceId),
			),
		).not.toBe(
			stkAccountReference(
				intent("pi_01923f3a-7c2e-7000-8000-9b8a7c6d5e4f", invoiceId),
			),
		);
	});

	test("the reference is 12 alphanumeric characters and stable for one intent", () => {
		const id = "pi_01923f3a-7c2e-7000-8000-c3a1f0e2d4b6";
		const reference = stkAccountReference(intent(id));
		expect(reference).toMatch(/^[0-9a-z]{12}$/);
		expect(stkAccountReference(intent(id))).toBe(reference);
	});
});
