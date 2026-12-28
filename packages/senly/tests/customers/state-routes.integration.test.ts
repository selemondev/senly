import { BenefitType, Currency } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { buildCustomerState } from "@/core/benefits/customer-state";
import { grantBenefitsForPurchase } from "@/core/benefits/grant-service";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();

const EXTERNAL_IDS = [
	"auth0|123",
	"a@b.com",
	"a/b",
	"with space",
	"100%",
	"a%20b",
];

type StateBody = { object: string; customer_id: string };

describe.skipIf(skip !== null)("customers.state routes", () => {
	let app: TestClockApp;
	let seq = 0;

	beforeAll(async () => {
		app = await createTestClockApp();
	}, 120_000);

	afterAll(async () => {
		await app?.teardown();
	}, 120_000);

	const seedCustomer = (externalId?: string) => {
		seq += 1;
		const input: Parameters<
			TestClockApp["context"]["internalAdapter"]["createCustomer"]
		>[0] = {
			email: `state-route-${Date.now()}-${seq}@example.com`,
			first_name: "Akinyi",
		};
		if (externalId) input.external_id = externalId;
		return app.context.internalAdapter.createCustomer(input);
	};

	const grantCustomBenefit = async (customerId: string) => {
		seq += 1;
		const benefit = await app.context.internalAdapter.createBenefit({
			type: BenefitType.CUSTOM,
			name: `Support ${seq}`,
			slug: `state-route-support-${Date.now()}-${seq}`,
			properties: { note: "Support" },
		});
		const intent = await app.context.internalAdapter.createPaymentIntent({
			amount: 10_000,
			currency: Currency.KES,
			phone_number: "+254700000002",
			customer_id: customerId,
			provider: "mobile",
		});
		await grantBenefitsForPurchase(app.context, {
			customerId,
			benefitIds: [benefit.id],
			paymentIntentId: intent.id,
		});
		return benefit;
	};

	test("senly.customers.state({ id }) equals buildCustomerState", async () => {
		const customer = await seedCustomer();
		const benefit = await grantCustomBenefit(customer.id);

		const state = await app.senly.customers.state({ id: customer.id });
		const built = await buildCustomerState(
			app.context.internalAdapter,
			customer.id,
		);

		expect(built).not.toBeNull();
		expect(state).toEqual({ ...built, generated_at: expect.any(Number) });
		expect(state.benefits.map((entry) => entry.benefit_id)).toEqual([
			benefit.id,
		]);
	});

	test("GET /customers/:id/state answers over HTTP", async () => {
		const customer = await seedCustomer();

		const response = await app.request<StateBody>(
			"GET",
			`/customers/${customer.id}/state`,
		);

		expect(response.status).toBe(200);
		expect(response.json).toMatchObject({
			object: "customer_state",
			customer_id: customer.id,
		});
	});

	test("GET /customers/:id still returns the customer", async () => {
		const customer = await seedCustomer();

		const response = await app.request<{ object: string; id: string }>(
			"GET",
			`/customers/${customer.id}`,
		);

		expect(response.status).toBe(200);
		expect(response.json).toMatchObject({
			object: "customer",
			id: customer.id,
		});
	});

	test("unknown customers answer 404", async () => {
		const byId = await app.request(
			"GET",
			"/customers/cus_01923f3a-7c2e-7000-8000-0000000000ff/state",
		);
		const byExternalId = await app.request(
			"GET",
			`/customers/external/${encodeURIComponent("nobody|0")}/state`,
		);

		expect(byId.status).toBe(404);
		expect(byExternalId.status).toBe(404);
	});

	test.each(EXTERNAL_IDS)(
		"stateByExternalId finds %s in process and over HTTP",
		async (externalId) => {
			const customer = await seedCustomer(externalId);

			const state = await app.senly.customers.stateByExternalId({
				external_id: externalId,
			});
			const response = await app.request<StateBody>(
				"GET",
				`/customers/external/${encodeURIComponent(externalId)}/state`,
			);

			expect(state.customer_id).toBe(customer.id);
			expect(response.status).toBe(200);
			expect(response.json.customer_id).toBe(customer.id);
		},
	);
});
