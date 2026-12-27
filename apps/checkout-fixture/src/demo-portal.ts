import {
	type CheckoutClient,
	type CustomerPortalClient,
	createCustomerPortalClient,
} from "@senly/billing-core";

import { buildPdf } from "../../../packages/senly/src/documents/pdf";
import type { FixtureInvoice } from "./demo-transport";

const API_URL = "https://fixture.test/api/billing";
const TOKEN = "cps_fixture";
const DAY = 86_400;

type DemoState = {
	invoicePaid: boolean;
	cancelAtPeriodEnd: boolean;
	defaultMethodId: string;
	collection: "SEND_INVOICE";
	saved: { id: string; phone: string }[];
	pending: { phone: string; approvesAt: number } | null;
	usd: boolean;
};

const planPrice = (state: DemoState): FixtureInvoice =>
	state.usd
		? { currency: "USD", amount: 3_480 }
		: { currency: "KES", amount: 450_000 };

type DemoBody =
	| ReturnType<typeof summary>
	| ReturnType<typeof invoices>
	| ReturnType<typeof subscriptions>
	| ReturnType<typeof paymentMethods>
	| ReturnType<typeof usage>
	| ReturnType<typeof confirmation>
	| { id: string }
	| { code: string };

function json(body: DemoBody, status = 200): Response {
	return Response.json(body, { status });
}

function summary(state: DemoState) {
	return {
		customer: {
			name: "Wanjiku Kamau",
			email: "wanjiku@example.com",
			phone_number: "+254 7** *** 678",
		},
		merchant: { name: "Acme" },
		balances: state.usd ? { USD: 500 } : { KES: 25_000 },
	};
}

function invoices(now: number, state: DemoState) {
	const { currency, amount } = planPrice(state);
	return {
		data: [
			{
				id: "in_fixture_open",
				number: "ACME-0042",
				status: state.invoicePaid ? "PAID" : "OPEN",
				currency,
				total: amount,
				due_date: now + 5 * DAY,
				created_at: now - 2 * DAY,
				finalized_at: now - 2 * DAY,
			},
			{
				id: "in_fixture_paid",
				number: "ACME-0041",
				status: "PAID",
				currency,
				total: amount,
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
				collection_method: state.collection,
				payment_method_id: state.defaultMethodId,
				items: [
					{
						product_name: "Pro Plan",
						unit_amount: planPrice(state).amount,
						currency: planPrice(state).currency,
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
	if (state.usd) return { data: [] };
	if (state.pending && Date.now() >= state.pending.approvesAt) {
		const id = `pm_fixture_added_${state.saved.length}`;
		state.saved.push({ id, phone: state.pending.phone });
		state.defaultMethodId = id;
		state.pending = null;
	}
	return {
		data: state.saved.map(({ id, phone }) => ({
			id,
			provider: "DARAJA",
			phone_number: phone,
			is_default: state.defaultMethodId === id,
		})),
	};
}

function confirmation(phone: string) {
	return {
		object: "payment_method_confirmation",
		status: "pending",
		phone_number: phone,
		payment_intent_id: "pi_fixture_confirm",
		amount: 100,
		currency: "KES",
	};
}

function maskPhone(raw: string): string {
	const digits = raw.replace(/\D/g, "");
	return `+254 7** *** ${digits.slice(-3)}`;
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

function createDemoPortalFetch(scenario: string | null, state: DemoState) {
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
			if (path === "/payment_methods") {
				const phone = maskPhone(
					/"phone_number":"([^"]*)"/.exec(String(init?.body ?? ""))?.[1] ?? "",
				);
				state.pending = {
					phone,
					approvesAt: Date.now() + 6_000,
				};
				return json(confirmation(phone), 202);
			}
			return json({ code: "NOT_FOUND" }, 404);
		}
		switch (path) {
			case "":
				return json(summary(state));
			case "/invoices":
				return json(invoices(now, state));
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

/** A portal client served by in-memory demo data. `?portal=invoice` bills the plan by invoice; `?portal=stablecoin` bills a USD plan by invoice with no saved methods; `?portal=expired` or `?portal=error` picks a failure. Paying an invoice opens the demo checkout, and an added number is approved after 6 seconds. */
export function createFixturePortalClient(
	search: string,
	openCheckout: (price: FixtureInvoice) => CheckoutClient,
): CustomerPortalClient {
	const scenario = new URLSearchParams(search).get("portal");
	const state: DemoState = {
		invoicePaid: false,
		cancelAtPeriodEnd: false,
		defaultMethodId: scenario === "stablecoin" ? "" : "pm_fixture_main",
		collection: "SEND_INVOICE",
		saved: [
			{ id: "pm_fixture_main", phone: "+254 7** *** 678" },
			{ id: "pm_fixture_work", phone: "+254 7** *** 321" },
		],
		pending: null,
		usd: scenario === "stablecoin",
	};
	const documents = new Map<string, string>();
	const client = createCustomerPortalClient({
		apiURL: API_URL,
		token: TOKEN,
		fetch: createDemoPortalFetch(scenario, state),
		locales: "en-KE",
	});
	return {
		...client,
		async invoiceCheckout(id) {
			if (id !== "in_fixture_open" || state.invoicePaid)
				throw new Error("No open invoice");
			const method = state.saved.find(({ id }) => id === state.defaultMethodId);
			const checkout = openCheckout({
				...planPrice(state),
				phone: method?.phone,
			});
			const unsubscribe = checkout.subscribe(() => {
				if (checkout.getSnapshot().attempt?.stage !== "succeeded") return;
				unsubscribe();
				state.invoicePaid = true;
				void client.refresh();
			});
			return checkout;
		},
		invoicePdfUrl(id) {
			const data = client.getSnapshot().data;
			const invoice = data?.invoices.find((row) => row.id === id);
			if (!invoice) throw new Error("Invoice not found");
			const title = `Invoice ${invoice.number}`;
			const lines = [
				title,
				`${data?.merchantName} · ${invoice.date}`,
				`Billed to ${data?.customer.name}`,
				`Pro Plan · 3 months · ${invoice.amount}`,
				invoice.status === "paid" ? "Paid" : `Open · Due ${invoice.dueDate}`,
			];
			const pdf = buildPdf({
				title,
				pages: [
					lines.map((text, index) => ({
						kind: "text",
						x: 48,
						y: 780 - index * 32,
						text,
						font: index === 0 ? "bold" : "regular",
						size: index === 0 ? 20 : 12,
					})),
				],
			});
			const previous = documents.get(id);
			if (previous) URL.revokeObjectURL(previous);
			const url = URL.createObjectURL(
				new Blob([pdf], { type: "application/pdf" }),
			);
			documents.set(id, url);
			return url;
		},
		destroy() {
			for (const url of documents.values()) URL.revokeObjectURL(url);
			client.destroy();
		},
	};
}
