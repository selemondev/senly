import {
	type CheckoutClient,
	type CustomerPortalClient,
	createCustomerPortalClient,
} from "@senly/billing-core";

const API_URL = "https://fixture.test/api/billing";
const TOKEN = "cps_fixture";
const DAY = 86_400;

type DemoState = {
	cancelAtPeriodEnd: boolean;
	defaultMethodId: string;
};

type DemoBody =
	| ReturnType<typeof summary>
	| ReturnType<typeof invoices>
	| ReturnType<typeof subscriptions>
	| ReturnType<typeof paymentMethods>
	| ReturnType<typeof usage>
	| { id: string }
	| { code: string };

function json(body: DemoBody, status = 200): Response {
	return Response.json(body, { status });
}

function summary() {
	return {
		customer: {
			name: "Wanjiku Kamau",
			email: "wanjiku@example.com",
			phone_number: "+254 7** *** 678",
		},
		balances: { KES: 25_000 },
	};
}

function invoices(now: number) {
	return {
		data: [
			{
				id: "in_fixture_open",
				number: "ACME-0042",
				status: "OPEN",
				currency: "KES",
				total: 450_000,
				due_date: now + 5 * DAY,
				created_at: now - 2 * DAY,
				finalized_at: now - 2 * DAY,
			},
			{
				id: "in_fixture_paid",
				number: "ACME-0041",
				status: "PAID",
				currency: "KES",
				total: 450_000,
				due_date: now - 85 * DAY,
				created_at: now - 92 * DAY,
				finalized_at: now - 92 * DAY,
			},
		],
	};
}

function subscriptions(now: number, state: DemoState) {
	return {
		data: [
			{
				id: "sub_fixture",
				status: "ACTIVE",
				current_period_end: now + 60 * DAY,
				trial_end: null,
				cancel_at_period_end: state.cancelAtPeriodEnd,
				items: [
					{
						product_name: "Pro Plan",
						unit_amount: 450_000,
						currency: "KES",
						billing_interval: "MONTH",
						billing_interval_count: 3,
						quantity: 1,
					},
				],
			},
		],
	};
}

function paymentMethods(state: DemoState) {
	return {
		data: [
			{
				id: "pm_fixture_main",
				provider: "DARAJA",
				phone_number: "+254 7** *** 678",
				is_default: state.defaultMethodId === "pm_fixture_main",
			},
			{
				id: "pm_fixture_work",
				provider: "DARAJA",
				phone_number: "+254 7** *** 321",
				is_default: state.defaultMethodId === "pm_fixture_work",
			},
		],
	};
}

function usage(now: number) {
	return {
		data: [
			{
				meter_id: "mtr_fixture_api",
				meter_name: "API calls",
				subscription_id: "sub_fixture",
				period_end: now + 60 * DAY,
				measured_usage: 6_400,
				available_credits: 10_000,
			},
		],
	};
}

function createDemoPortalFetch(scenario: string | null) {
	const state: DemoState = {
		cancelAtPeriodEnd: false,
		defaultMethodId: "pm_fixture_main",
	};
	return async (input: string, init?: RequestInit): Promise<Response> => {
		if (scenario === "expired") return json({ code: "UNAUTHORIZED" }, 401);
		if (scenario === "error") return json({ code: "INTERNAL" }, 500);
		const path = new URL(input).pathname.replace(
			`/api/billing/customer_portal/${TOKEN}`,
			"",
		);
		const method = init?.method ?? "GET";
		const now = Math.floor(Date.now() / 1000);
		if (method === "POST") {
			if (path === "/subscriptions/sub_fixture/cancel") {
				state.cancelAtPeriodEnd = true;
				return json({ id: "sub_fixture" });
			}
			if (path === "/subscriptions/sub_fixture/resume") {
				state.cancelAtPeriodEnd = false;
				return json({ id: "sub_fixture" });
			}
			const madeDefault = /^\/payment_methods\/([^/]+)\/default$/.exec(path);
			if (madeDefault?.[1]) {
				state.defaultMethodId = madeDefault[1];
				return json({ id: madeDefault[1] });
			}
			return json({ code: "NOT_FOUND" }, 404);
		}
		switch (path) {
			case "":
				return json(summary());
			case "/invoices":
				return json(invoices(now));
			case "/subscriptions":
				return json(subscriptions(now, state));
			case "/payment_methods":
				return json(paymentMethods(state));
			case "/usage":
				return json(usage(now));
			default:
				return json({ code: "NOT_FOUND" }, 404);
		}
	};
}

/** A portal client served by in-memory demo data; `?portal=expired` or `?portal=error` picks a failure. Paying an invoice opens the demo checkout. */
export function createFixturePortalClient(
	search: string,
	openCheckout: () => CheckoutClient,
): CustomerPortalClient {
	const client = createCustomerPortalClient({
		apiURL: API_URL,
		token: TOKEN,
		fetch: createDemoPortalFetch(new URLSearchParams(search).get("portal")),
		locales: "en-KE",
	});
	return { ...client, invoiceCheckout: async () => openCheckout() };
}
