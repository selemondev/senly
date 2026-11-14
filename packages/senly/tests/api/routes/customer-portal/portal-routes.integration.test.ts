import { BillingInterval, Currency, Price, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

const unavailable = testClockUnavailable();

type Portal = { id: string; token: string };
type ErrorBody = { error: { code: string } };
type PortalSubscription = {
	id: string;
	cancel_at_period_end: boolean;
	items: { unit_amount: number }[];
};
type PortalMethod = { id: string; is_default: boolean };

describe.skipIf(unavailable !== null)(
	"customer portal routes show and change one customer's own data (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;
		let seq = 0;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const created = async <T>(path: string, body: unknown): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect([200, 201], `${path}: ${JSON.stringify(result.json)}`).toContain(
				result.status,
			);
			return result.json;
		};

		const customer = () => {
			seq += 1;
			return created<{ id: string }>("/customers", {
				email: `portal-routes-${seq}-${crypto.randomUUID().slice(0, 8)}@example.co.ke`,
				first_name: "Akinyi",
				last_name: "Odhiambo",
				phone_number: `+25471400${String(seq).padStart(4, "0")}`,
			});
		};

		const subscribed = async (customerId: string, unitAmount: number) => {
			const product = await created<{ id: string }>("/products", {
				name: `Portal routes plan ${crypto.randomUUID().slice(0, 8)}`,
				type: Product.SERVICE,
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: unitAmount,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
			return created<{ id: string }>("/subscriptions", {
				customer_id: customerId,
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: "SEND_INVOICE",
				days_until_due: 30,
			});
		};

		const portalFor = (customerId: string, expiresIn = 3600) =>
			created<Portal>("/customer_portal/sessions", {
				customer_id: customerId,
				expires_in: expiresIn,
			});

		it("the summary, invoice list and subscription list hold only the token's customer's data, with the phone number masked", async () => {
			const a = await customer();
			const b = await customer();
			await subscribed(a.id, 10_000);
			await subscribed(b.id, 25_000);
			const portal = await portalFor(a.id);
			const base = `/customer_portal/${portal.token}`;

			const summary = await app.request<{
				object: string;
				customer: { id: string; name: string; phone_number: string };
				open_invoice_count: number;
				amount_due: number;
				currency: string;
			}>("GET", base);
			const invoices = await app.request<{
				data: { amount_due: number; status: string; pay_url: string | null }[];
			}>("GET", `${base}/invoices`);
			const subscriptions = await app.request<{
				data: PortalSubscription[];
			}>("GET", `${base}/subscriptions`);

			expect({
				status: summary.status,
				object: summary.json.object,
				customerId: summary.json.customer.id,
				name: summary.json.customer.name,
				masked: summary.json.customer.phone_number !== "+254714000001",
				currency: summary.json.currency,
				invoiceAmounts: invoices.json.data.map((i) => i.amount_due),
				subscriptionAmounts: subscriptions.json.data.flatMap((s) =>
					s.items.map((item) => item.unit_amount),
				),
			}).toEqual({
				status: 200,
				object: "customer_portal",
				customerId: a.id,
				name: "Akinyi Odhiambo",
				masked: true,
				currency: "KES",
				invoiceAmounts: [10_000],
				subscriptionAmounts: [10_000],
			});
			expect(summary.json.open_invoice_count).toBe(1);
			expect(summary.json.amount_due).toBe(10_000);
			expect(invoices.json.data[0]?.pay_url).toEqual(expect.any(String));
		}, 120_000);

		it("cancel schedules the cancellation at period end, a second cancel changes nothing, and resume undoes it", async () => {
			const a = await customer();
			const subscription = await subscribed(a.id, 10_000);
			const portal = await portalFor(a.id);
			const base = `/customer_portal/${portal.token}/subscriptions/${subscription.id}`;

			const notYet = await app.request<ErrorBody>("POST", `${base}/resume`, {});
			const canceled = await app.request<PortalSubscription>(
				"POST",
				`${base}/cancel`,
				{},
			);
			const again = await app.request<PortalSubscription>(
				"POST",
				`${base}/cancel`,
				{},
			);
			const resumed = await app.request<PortalSubscription>(
				"POST",
				`${base}/resume`,
				{},
			);
			const stored = await app.request<{ cancel_at_period_end: boolean }>(
				"GET",
				`/subscriptions/${subscription.id}`,
			);

			expect({
				notYet: [notYet.status, notYet.json.error.code],
				canceled: [canceled.status, canceled.json.cancel_at_period_end],
				again: [again.status, again.json.cancel_at_period_end],
				resumed: [resumed.status, resumed.json.cancel_at_period_end],
				stored: stored.json.cancel_at_period_end,
			}).toEqual({
				notYet: [409, "SUBSCRIPTION_NOT_CANCELING"],
				canceled: [200, true],
				again: [200, true],
				resumed: [200, false],
				stored: false,
			});
		}, 120_000);

		it("a saved M-PESA number becomes the default, listing shows one default, and making the first number default again moves it back", async () => {
			const a = await customer();
			await created("/payment_methods", {
				customer_id: a.id,
				phone_number: "+254714009001",
			});
			await created("/payment_methods", {
				customer_id: a.id,
				phone_number: "+254714009002",
			});
			const portal = await portalFor(a.id);
			const base = `/customer_portal/${portal.token}/payment_methods`;

			const first = await app.request<PortalMethod>("POST", base, {
				phone_number: "+254714009001",
			});
			const second = await app.request<PortalMethod>("POST", base, {
				phone_number: "+254714009002",
			});
			const afterSecond = await app.request<{ data: PortalMethod[] }>(
				"GET",
				base,
			);
			const back = await app.request<PortalMethod>(
				"POST",
				`${base}/${first.json.id}/default`,
				{},
			);
			const afterBack = await app.request<{ data: PortalMethod[] }>(
				"GET",
				base,
			);
			const defaultsOf = (list: PortalMethod[]) =>
				list.flatMap((method) => (method.is_default ? [method.id] : []));

			expect({
				first: first.status,
				second: second.status,
				secondDefault: defaultsOf(afterSecond.json.data),
				total: afterSecond.json.data.length,
				back: back.status,
				backDefault: defaultsOf(afterBack.json.data),
			}).toEqual({
				first: 201,
				second: 201,
				secondDefault: [second.json.id],
				total: 2,
				back: 200,
				backDefault: [first.json.id],
			});
		}, 120_000);

		it("a new M-PESA number gets a KES 1 prompt and is not saved and not the default until the prompt is approved", async () => {
			const a = await customer();
			const saved = await created<{ id: string }>("/payment_methods", {
				customer_id: a.id,
				phone_number: "+254714009011",
			});
			const portal = await portalFor(a.id);
			const base = `/customer_portal/${portal.token}/payment_methods`;
			await app.request<PortalMethod>("POST", base, {
				phone_number: "+254714009011",
			});

			const added = await app.request<{
				object: string;
				status: string;
				phone_number: string;
				payment_intent_id: string;
			}>("POST", base, { phone_number: "+254714009012" });
			const repeated = await app.request<{ payment_intent_id: string }>(
				"POST",
				base,
				{ phone_number: "+254714009012" },
			);
			const listed = await app.request<{ data: PortalMethod[] }>("GET", base);
			const intent = await app.request<{
				amount: number;
				status: string;
				phone_number: string;
			}>("GET", `/payment_intents/${added.json.payment_intent_id}`);

			expect({
				added: [added.status, added.json.object, added.json.status],
				masked: added.json.phone_number.includes("9012"),
				repeatedSameIntent:
					repeated.json.payment_intent_id === added.json.payment_intent_id,
				listed: listed.json.data.map((method) => [
					method.id,
					method.is_default,
				]),
				intent: [intent.json.amount, intent.json.phone_number],
			}).toEqual({
				added: [202, "payment_method_confirmation", "pending"],
				masked: true,
				repeatedSameIntent: true,
				listed: [[saved.id, true]],
				intent: [100, "+254714009012"],
			});
		}, 120_000);

		it("the usage list is empty without a metered subscription, a session retrieves by id, and an unknown session id is 404", async () => {
			const a = await customer();
			await subscribed(a.id, 10_000);
			const portal = await portalFor(a.id);
			const usage = await app.request<{ data: unknown[] }>(
				"GET",
				`/customer_portal/${portal.token}/usage`,
			);
			const session = await app.request<{ id: string }>(
				"GET",
				`/customer_portal/sessions/${portal.id}`,
			);
			const missing = await app.request<ErrorBody>(
				"GET",
				"/customer_portal/sessions/cps_01a1d200-291e-71ef-b221-c126ea6c45ff",
			);

			expect({
				usage: [usage.status, usage.json.data],
				session: [session.status, session.json.id],
				missing: missing.status,
			}).toEqual({
				usage: [200, []],
				session: [200, portal.id],
				missing: 404,
			});
		}, 120_000);

		it("a merchant lists one customer's sessions without tokens, and one call revokes every live session so each link answers 401", async () => {
			const a = await customer();
			const b = await customer();
			const first = await portalFor(a.id);
			const second = await portalFor(a.id);
			const other = await portalFor(b.id);
			const spent = await portalFor(a.id);
			await created(`/customer_portal/sessions/${spent.id}/revoke`, {});

			const list = await app.request<{
				data: Record<string, unknown>[];
				has_more: boolean;
			}>("GET", `/customer_portal/sessions?customer_id=${a.id}`);
			const revoked = await created<{ object: string; revoked: number }>(
				"/customer_portal/sessions/revoke_all",
				{ customer_id: a.id },
			);
			const answers = await Promise.all(
				[first, second, other].map((portal) =>
					app.request<ErrorBody>("GET", `/customer_portal/${portal.token}`),
				),
			);
			const again = await created<{ revoked: number }>(
				"/customer_portal/sessions/revoke_all",
				{ customer_id: a.id },
			);
			const missing = await app.request<ErrorBody>(
				"POST",
				"/customer_portal/sessions/revoke_all",
				{ customer_id: "cus_01a1d200-291e-71ef-b221-c126ea6c45ff" },
			);

			expect({
				listStatus: list.status,
				ids: list.json.data.map((row) => row.id).toSorted(),
				hasToken: list.json.data.some((row) => "token" in row || "url" in row),
				revoked: [revoked.object, revoked.revoked],
				statuses: answers.map((answer) => answer.status),
				again: again.revoked,
				missing: missing.status,
			}).toEqual({
				listStatus: 200,
				ids: [first.id, second.id, spent.id].toSorted(),
				hasToken: false,
				revoked: ["customer_portal_session_revocation", 2],
				statuses: [401, 401, 200],
				again: 0,
				missing: 404,
			});
		}, 120_000);
	},
);
