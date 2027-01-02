import { afterEach, describe, expect, it, vi } from "vitest";

import {
	portalInvoiceStatus,
	portalOpenInvoiceCount,
} from "../src/customer-portal";
import {
	CUSTOMER_PORTAL_ACTION_ERRORS,
	type CustomerPortalClient,
	type CustomerPortalClientSnapshot,
	type CustomerPortalFetch,
	createCustomerPortalClient,
} from "../src/customer-portal-client";
import { isInvoicePayable } from "../src/invoices";

const API = "https://api.example.com/v1/";
const PREFIX = "https://api.example.com/v1/customer_portal/cpt_token";

type Route = { status: number; body?: object };

const SUMMARY = {
	object: "customer_portal",
	customer: {
		id: "cus_1",
		name: "Amina Otieno",
		email: "amina@example.com",
		phone_number: "+2547****678",
	},
	merchant: { name: "Kilimo Supplies" },
	balances: { KES: 50_000, USD: 1_250 },
};

const subscription = (
	cancelAtPeriodEnd: boolean,
	collection: {
		collection_method?: string;
		payment_method_id?: string | null;
	} = { collection_method: "SEND_INVOICE", payment_method_id: "pm_1" },
) => ({
	id: "sub_1",
	object: "subscription",
	status: "ACTIVE",
	items: [
		{
			id: "si_1",
			product_name: "Pro",
			unit_amount: 250_000,
			currency: "KES",
			billing_interval: "MONTH",
			quantity: 2,
		},
	],
	current_period_start: 1_798_761_600,
	current_period_end: 1_801_440_000,
	trial_end: null,
	cancel_at_period_end: cancelAtPeriodEnd,
	...collection,
});

const method = (id: string, phone: string, isDefault: boolean) => ({
	id,
	object: "payment_method",
	provider: "DARAJA",
	phone_number: phone,
	is_default: isDefault,
});

const list = (data: object[]) => ({ object: "list", data, has_more: false });

function portalRoutes(overrides: readonly [string, Route][] = []) {
	const routes = new Map<string, Route>([
		[`GET ${PREFIX}`, { status: 200, body: SUMMARY }],
		[
			`GET ${PREFIX}/invoices?limit=100`,
			{
				status: 200,
				body: list([
					{
						id: "in_1",
						number: "INV-0001",
						status: "PAID",
						currency: "KES",
						total: 500_000,
						due_date: null,
						created_at: 1_798_761_600,
						finalized_at: 1_798_761_600,
					},
					{
						id: "in_2",
						number: null,
						status: "OPEN",
						currency: "USD",
						total: 1_999,
						due_date: 1_700_000_000,
						created_at: 1_699_000_000,
						finalized_at: null,
					},
				]),
			},
		],
		[
			`GET ${PREFIX}/subscriptions`,
			{
				status: 200,
				body: list([subscription(false)]),
			},
		],
		[
			`GET ${PREFIX}/payment_methods`,
			{
				status: 200,
				body: list([method("pm_1", "+2547****678", true)]),
			},
		],
		[
			`GET ${PREFIX}/usage`,
			{
				status: 200,
				body: list([
					{
						meter_id: "mtr_1",
						meter_name: "API calls",
						subscription_id: "sub_1",
						period_end: 1_801_440_000,
						measured_usage: 420,
						available_credits: 1_000,
						billable_usage: 0,
					},
					{
						meter_id: "mtr_2",
						meter_name: "Exports",
						subscription_id: "sub_1",
						measured_usage: 100,
						available_credits: 0,
						billable_usage: 60,
					},
				]),
			},
		],
		...overrides,
	]);
	const calls: { url: string; init?: RequestInit }[] = [];
	const fetch = vi.fn(async (url: string, init?: RequestInit) => {
		calls.push({ url, init });
		const route = routes.get(`${init?.method ?? "GET"} ${url}`);
		if (!route) return new Response(null, { status: 500 });
		return new Response(route.body ? JSON.stringify(route.body) : null, {
			status: route.status,
			headers: { "Content-Type": "application/json" },
		});
	});
	return { routes, calls, fetch };
}

function client(fetch: CustomerPortalFetch) {
	return createCustomerPortalClient({
		apiURL: API,
		token: "cpt_token",
		fetch,
		locales: "en-US",
		timeZone: "UTC",
	});
}

const settled = (portal: CustomerPortalClient) =>
	vi.waitFor(() => expect(portal.getSnapshot().status).not.toBe("loading"));

describe("createCustomerPortalClient", () => {
	it("distinguishes a quoted phone confirmation from a portal without the capability", async () => {
		for (const quote of [
			null,
			{ network: "bank", label: "Bank prompt", currency: "GHS", amount: 150 },
		]) {
			const { fetch } = portalRoutes([
				[
					`GET ${PREFIX}`,
					{ status: 200, body: { ...SUMMARY, phone_confirmation: quote } },
				],
			]);
			const portal = client(fetch);
			await settled(portal);
			expect(portal.getSnapshot().data?.phoneConfirmation).toEqual(
				quote ? { label: "Bank prompt", amount: "GHS 1.50" } : null,
			);
			portal.destroy();
		}
	});

	it("shows the saved network instead of the merchant's provider registration", async () => {
		const { fetch, routes } = portalRoutes();
		routes.set(`GET ${PREFIX}/payment_methods`, {
			status: 200,
			body: list([
				{
					...method("pm_a", "…456", true),
					provider: "custom",
					network: { id: "mpesa", label: "M-PESA", currency: "KES" },
				},
				{
					...method("pm_b", "…789", false),
					provider: "mobile",
					network: { id: "bank", label: "Bank prompt", currency: "GHS" },
				},
				{ ...method("pm_c", "…345", false), provider: "private-registration" },
			]),
		});
		const portal = client(fetch);
		await settled(portal);
		expect(portal.getSnapshot().data?.paymentMethods).toMatchObject([
			{ label: "M-Pesa", currency: "KES" },
			{ label: "Bank prompt", currency: "GHS" },
			{ label: "Mobile money" },
		]);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("maps every portal route into CustomerPortal props", async () => {
		const { fetch, calls } = portalRoutes();
		const portal = client(fetch);
		expect(portal.getSnapshot().status).toBe("loading");
		await settled(portal);

		expect(portal.getSnapshot()).toEqual({
			status: "ready",
			pending: null,
			actionError: null,
			methodConfirmation: null,
			data: {
				customer: { name: "Amina Otieno", email: "amina@example.com" },
				merchantName: "Kilimo Supplies",
				subscription: {
					id: "sub_1",
					planName: "Pro",
					status: "active",
					amount: "KES 5,000.00",
					interval: "month",
					intervalCount: 1,
					cancelAtPeriodEnd: false,
					collection: "invoice",
					currency: "KES",
					paymentMethodId: "pm_1",
					renewsOn: "Feb 1, 2027",
					nextChargeOn: "Feb 1, 2027",
				},
				paymentMethods: [
					{
						id: "pm_1",
						label: "M-Pesa",
						network: { label: "M-Pesa" },
						detail: "+2547****678",
						isDefault: true,
						chargeable: true,
						currency: "KES",
					},
				],
				invoices: [
					{
						id: "in_1",
						number: "INV-0001",
						date: "Jan 1, 2027",
						amount: "KES 5,000.00",
						status: "paid",
					},
					{
						id: "in_2",
						number: "in_2",
						date: "Nov 3, 2023",
						dueDate: "Nov 14, 2023",
						amount: "USD 19.99",
						status: "overdue",
					},
				],
				balances: [
					{ currency: "KES", amount: 50_000 },
					{ currency: "USD", amount: 1_250 },
				],
				usage: [
					{
						id: "mtr_1",
						name: "API calls",
						used: 420,
						availableCredits: 1_000,
						billableUsage: 0,
						unit: "",
						resetsOn: "Feb 1, 2027",
					},
					{
						id: "mtr_2",
						name: "Exports",
						used: 100,
						availableCredits: 0,
						billableUsage: 60,
						unit: "",
					},
				],
			},
		});
		expect(calls.every((call) => call.init?.credentials === "omit")).toBe(true);
		expect(portal.invoicePdfUrl("in_1")).toBe(`${PREFIX}/invoices/in_1/pdf`);
	});

	it("keeps overdue open invoices payable and excludes uncollectible ones", async () => {
		const pastDue = {
			currency: "KES",
			total: 1_000,
			due_date: 1_700_000_000,
			created_at: 1_699_000_000,
		};
		const { fetch } = portalRoutes([
			[
				`GET ${PREFIX}/invoices?limit=100`,
				{
					status: 200,
					body: list([
						{ ...pastDue, id: "in_1", status: "UNCOLLECTIBLE" },
						{ ...pastDue, id: "in_2", status: "OPEN" },
					]),
				},
			],
		]);
		const portal = client(fetch);
		await settled(portal);
		const invoices = portal.getSnapshot().data?.invoices ?? [];
		expect(
			invoices.map(({ status }) => [
				portalInvoiceStatus[status].label,
				isInvoicePayable(status),
			]),
		).toEqual([
			["Uncollectible", false],
			["Overdue", true],
		]);
		expect(portalOpenInvoiceCount(invoices, undefined)).toBe(1);
	});

	it("displays the billable package count, including zero", async () => {
		const plan = subscription(false);
		const routes = portalRoutes([
			[
				`GET ${PREFIX}/subscriptions`,
				{
					status: 200,
					body: list([
						{
							...plan,
							items: [
								{ ...plan.items[0], quantity: 120, billable_quantity: 1 },
								{ ...plan.items[0], quantity: 12, billable_quantity: 0 },
							],
						},
					]),
				},
			],
		]);
		const portal = client(routes.fetch);
		await settled(portal);
		expect(portal.getSnapshot().data?.subscription?.amount).toBe(
			"KES 2,500.00",
		);
	});

	it("posts the offered price and timing and reloads the scheduled plan", async () => {
		const current = subscription(false);
		const request = {
			from_price_id: "price_current",
			price_id: "price_basic",
			quantity: 2,
			period_end: current.current_period_end,
			apply_at: "period_end",
		};
		const option = {
			...request,
			unit_amount: 10000,
			currency: "KES",
			product_name: "Basic",
			kind: "downgrade",
		};
		const item = { ...current.items[0], price_id: request.from_price_id };
		const listed = { ...current, items: [item] };
		const path = `GET ${PREFIX}/subscriptions`;
		const { routes, calls, fetch } = portalRoutes([
			[
				path,
				{ status: 200, body: list([{ ...listed, plan_changes: [option] }]) },
			],
			[
				`POST ${PREFIX}/subscriptions/sub_1/change_plan`,
				{ status: 200, body: {} },
			],
		]);
		const portal = client(fetch);
		await settled(portal);
		expect(
			portal.getSnapshot().data?.subscription?.planChanges?.[0],
		).toMatchObject({ name: "Basic", kind: "downgrade" });
		await portal.changePlan("sub_1", "price_other");
		expect(calls.some((call) => call.init?.method === "POST")).toBe(false);
		routes.set(path, {
			status: 200,
			body: list([{ ...listed, scheduled_plan: option }]),
		});
		await portal.changePlan("sub_1", "price_basic");
		expect(
			JSON.parse(
				String(calls.find((call) => call.init?.method === "POST")?.init?.body),
			),
		).toEqual(request);
		expect(
			portal.getSnapshot().data?.subscription?.scheduledPlan,
		).toMatchObject({
			name: "Basic",
			appliesAtNextCharge: true,
		});
		portal.destroy();
	});
	it.each([
		{ delay: 0, applies: false, effectiveOn: "Feb 1, 2027" },
		{ delay: 7200, applies: true, effectiveOn: "Feb 1, 2027" },
		{ delay: 86400, applies: true, effectiveOn: "Feb 2, 2027" },
	])(
		"shows the scheduled quantity when the renewal moves by $delay seconds",
		async ({ delay, applies, effectiveOn }) => {
			const current = subscription(false);
			const plan = {
				from_price_id: "price_current",
				price_id: "price_basic",
				quantity: 3,
				period_end: current.current_period_end + 3600,
				apply_at: "period_end",
				unit_amount: 10000,
				currency: "KES",
				product_name: "Basic",
				kind: "downgrade",
			};
			const listed = {
				...current,
				current_period_end: current.current_period_end + delay,
				items: [{ ...current.items[0], price_id: plan.from_price_id }],
				scheduled_plan: plan,
			};
			const { fetch, calls } = portalRoutes([
				[`GET ${PREFIX}/subscriptions`, { status: 200, body: list([listed]) }],
			]);
			const portal = client(fetch);
			await settled(portal);
			expect(
				portal.getSnapshot().data?.subscription?.scheduledPlan,
			).toMatchObject({
				name: "Basic",
				amount: "KES 300.00",
				effectiveOn,
				appliesAtNextCharge: applies,
			});
			await portal.changePlan("sub_1", plan.price_id);
			expect(calls.some((call) => call.init?.method === "POST")).toBe(false);
			portal.destroy();
		},
	);

	it("maps invoiced plans, a missing collection method and a missing merchant name", async () => {
		const invoiced = portalRoutes([
			[
				`GET ${PREFIX}`,
				{ status: 200, body: { ...SUMMARY, merchant: undefined } },
			],
			[
				`GET ${PREFIX}/subscriptions`,
				{
					status: 200,
					body: list([
						subscription(true, {
							collection_method: "SEND_INVOICE",
							payment_method_id: null,
						}),
					]),
				},
			],
		]);
		const portal = client(invoiced.fetch);
		await settled(portal);

		expect(portal.getSnapshot().data?.merchantName).toBeNull();
		const invoicedPlan = portal.getSnapshot().data?.subscription;
		expect(invoicedPlan).toMatchObject({
			collection: "invoice",
			paymentMethodId: null,
			renewsOn: "Feb 1, 2027",
		});
		expect(invoicedPlan).not.toHaveProperty("nextChargeOn");

		const older = portalRoutes([
			[
				`GET ${PREFIX}/subscriptions`,
				{ status: 200, body: list([subscription(false, {})]) },
			],
		]);
		const olderPortal = client(older.fetch);
		await settled(olderPortal);

		expect(olderPortal.getSnapshot().data?.subscription).toMatchObject({
			collection: "invoice",
			currency: "KES",
			paymentMethodId: null,
			nextChargeOn: "Feb 1, 2027",
		});
	});

	it.each([401, 404])(
		"reports an expired session when the token answers %i",
		async (status) => {
			const { fetch } = portalRoutes([[`GET ${PREFIX}`, { status }]]);
			const portal = client(fetch);
			await settled(portal);

			expect(portal.getSnapshot()).toMatchObject({
				status: "expired",
				data: null,
			});
		},
	);

	it("reports an error when the portal API fails for another reason", async () => {
		const { fetch } = portalRoutes([[`GET ${PREFIX}/usage`, { status: 503 }]]);
		const portal = client(fetch);
		await settled(portal);

		expect(portal.getSnapshot().status).toBe("error");
	});

	it("marks the action pending and reloads the portal after a cancel", async () => {
		const { fetch, routes } = portalRoutes();
		const portal = client(fetch);
		await settled(portal);
		routes.set(`POST ${PREFIX}/subscriptions/sub_1/cancel`, {
			status: 200,
			body: subscription(true),
		});
		routes.set(`GET ${PREFIX}/subscriptions`, {
			status: 200,
			body: list([subscription(true)]),
		});

		const pending: CustomerPortalClientSnapshot["pending"][] = [];
		portal.subscribe(() => pending.push(portal.getSnapshot().pending));
		await portal.cancelSubscription("sub_1");

		expect(pending).toContainEqual({ action: "cancel", id: "sub_1" });
		expect(portal.getSnapshot()).toMatchObject({
			status: "ready",
			pending: null,
			actionError: null,
			data: { subscription: { id: "sub_1", cancelAtPeriodEnd: true } },
		});
	});

	it("keeps the data and reports a plain message when an action fails", async () => {
		const { fetch, routes } = portalRoutes();
		const portal = client(fetch);
		await settled(portal);
		const before = portal.getSnapshot().data;
		routes.set(`POST ${PREFIX}/payment_methods/pm_1/default`, { status: 409 });

		await portal.makeDefaultPaymentMethod("pm_1");

		expect(portal.getSnapshot()).toEqual({
			status: "ready",
			data: before,
			pending: null,
			actionError: CUSTOMER_PORTAL_ACTION_ERRORS.make_default,
			methodConfirmation: null,
		});
	});

	it.each(["checkout", "method"])(
		"does not start %s work after the portal closes during a response",
		async (action) => {
			const { fetch, calls } = portalRoutes();
			const portal = client(fetch);
			await settled(portal);
			vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
			const body = Promise.withResolvers<object>();
			const reading = Promise.withResolvers<void>();
			const response = new Response(null, {
				status: action === "method" ? 202 : 200,
			});
			vi.spyOn(response, "json").mockImplementation(async () => {
				reading.resolve();
				return body.promise;
			});
			fetch.mockResolvedValueOnce(response);
			const pending =
				action === "checkout"
					? portal.invoiceCheckout("in_2")
					: portal.addPaymentMethod("0712 345 321");
			await reading.promise;
			portal.destroy();
			const before = calls.length;
			body.resolve(
				action === "checkout" ? { token: "pay_1" } : { phone_number: "…321" },
			);
			if (action === "checkout")
				await expect(pending).rejects.toThrow(
					"The portal client was destroyed.",
				);
			else await pending;
			await vi.advanceTimersByTimeAsync(3_000);
			expect(calls.length).toBe(before);
		},
	);

	it("resolves a checkout client for the invoice pay token", async () => {
		const { fetch, routes, calls } = portalRoutes();
		const portal = client(fetch);
		await settled(portal);
		routes.set(`POST ${PREFIX}/invoices/in_2/pay`, {
			status: 200,
			body: {
				object: "invoice_pay_token",
				token: "pay_1",
				pay_url: "https://pay.example.com/pay/pay_1",
			},
		});

		const checkout = await portal.invoiceCheckout("in_2");
		await vi.waitFor(() =>
			expect(calls.map((call) => call.url)).toContain(
				"https://api.example.com/v1/pay/pay_1/payment_options",
			),
		);
		expect(portal.getSnapshot().pending).toBeNull();
		checkout.destroy();
	});

	it("opens a configured popup on the invoice token and sends only the hosted selection", async () => {
		const selection = { type: "hosted" as const, id: "b".repeat(64) };
		const { fetch, calls } = portalRoutes([
			[
				`POST ${PREFIX}/invoices/in_2/pay`,
				{ status: 200, body: { token: "pay_popup" } },
			],
			[
				`GET ${API}pay/pay_popup/payment_options`,
				{
					status: 200,
					body: {
						currency: "USD",
						options: [{ ...selection, currency: "USD", label: "Card" }],
					},
				},
			],
			[
				`POST ${API}pay/pay_popup`,
				{
					status: 202,
					body: {
						status: "pending",
						next_action: {
							type: "popup",
							provider: "example",
							access_code: "popup-session",
						},
					},
				},
			],
		]);
		const open = vi.fn(async () => {});
		const portal = createCustomerPortalClient({
			apiURL: API,
			token: "cpt_token",
			fetch,
			popups: [{ id: "example", open }],
		});
		await settled(portal);
		const checkout = await portal.invoiceCheckout("in_2");
		await vi.waitFor(() =>
			expect(checkout.getSnapshot().options.status).toBe("ready"),
		);
		const result = await checkout.transport.pay(
			{ selection, idempotencyKey: "invoice-popup" },
			new AbortController().signal,
		);
		expect(result.nextAction.type).toBe("processing");
		expect(open).toHaveBeenCalledTimes(1);
		expect(JSON.parse(String(calls.at(-1)?.init?.body))).toEqual({ selection });
		checkout.destroy();
		portal.destroy();
	});

	it("adds a number that needs no prompt and reloads the methods", async () => {
		const { fetch, routes, calls } = portalRoutes();
		const portal = client(fetch);
		await settled(portal);
		const added = method("pm_2", "+2547****321", false);
		routes.set(`POST ${PREFIX}/payment_methods`, { status: 201, body: added });
		routes.set(`GET ${PREFIX}/payment_methods`, {
			status: 200,
			body: list([method("pm_1", "+2547****678", true), added]),
		});

		const pending: CustomerPortalClientSnapshot["pending"][] = [];
		portal.subscribe(() => pending.push(portal.getSnapshot().pending));
		await portal.addPaymentMethod("0712 345 321");

		const post = calls.find((call) => call.init?.method === "POST");
		expect(JSON.parse(String(post?.init?.body))).toEqual({
			phone_number: "0712 345 321",
		});
		expect(pending).toContainEqual({
			action: "add_method",
			id: "0712 345 321",
		});
		expect(portal.getSnapshot()).toMatchObject({
			pending: null,
			actionError: null,
			methodConfirmation: null,
		});
		expect(
			portal.getSnapshot().data?.paymentMethods.map((entry) => entry.id),
		).toEqual(["pm_1", "pm_2"]);
	});

	it("waits for the confirmation prompt and reloads once the new method appears", async () => {
		const { fetch, routes } = portalRoutes();
		const portal = client(fetch);
		await settled(portal);
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
		routes.set(`POST ${PREFIX}/payment_methods`, {
			status: 202,
			body: {
				object: "payment_method_confirmation",
				status: "pending",
				phone_number: "+2547****321",
				payment_intent_id: "pi_1",
				amount: 100,
				currency: "KES",
			},
		});

		await portal.addPaymentMethod("0712 345 321");
		expect(portal.getSnapshot()).toMatchObject({
			pending: null,
			methodConfirmation: {
				status: "awaiting_approval",
				phone: "+2547****321",
				amount: "KES 1.00",
			},
		});

		await vi.advanceTimersByTimeAsync(3_000);
		expect(portal.getSnapshot().methodConfirmation?.status).toBe(
			"awaiting_approval",
		);

		routes.set(`GET ${PREFIX}/payment_methods`, {
			status: 200,
			body: list([
				method("pm_1", "+2547****678", true),
				method("pm_2", "+2547****321", false),
			]),
		});
		await vi.advanceTimersByTimeAsync(3_000);
		await vi.waitFor(() =>
			expect(portal.getSnapshot().methodConfirmation).toBeNull(),
		);
		expect(
			portal.getSnapshot().data?.paymentMethods.map((entry) => entry.id),
		).toEqual(["pm_1", "pm_2"]);
		portal.destroy();
	});

	it("reports the prompt as not approved after 120 seconds", async () => {
		const { fetch, routes } = portalRoutes();
		const portal = client(fetch);
		await settled(portal);
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
		routes.set(`POST ${PREFIX}/payment_methods`, {
			status: 202,
			body: {
				object: "payment_method_confirmation",
				status: "pending",
				phone_number: "+2547****321",
				payment_intent_id: "pi_1",
			},
		});

		await portal.addPaymentMethod("0712 345 321");
		expect(portal.getSnapshot().methodConfirmation).toEqual({
			status: "awaiting_approval",
			phone: "+2547****321",
			amount: null,
		});

		for (let elapsed = 3_000; elapsed < 120_000; elapsed += 3_000) {
			await vi.advanceTimersByTimeAsync(3_000);
		}
		expect(portal.getSnapshot().methodConfirmation?.status).toBe(
			"awaiting_approval",
		);
		await vi.advanceTimersByTimeAsync(3_000);
		await vi.waitFor(() =>
			expect(portal.getSnapshot().methodConfirmation).toEqual({
				status: "not_approved",
				phone: "+2547****321",
			}),
		);
		portal.destroy();
	});
});
