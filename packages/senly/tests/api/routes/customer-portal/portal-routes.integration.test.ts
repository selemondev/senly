import {
	BillingInterval,
	Currency,
	PaymentIntentStatus,
	Price,
	Product,
} from "@senly/shared";
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	it,
	vi,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import {
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

const unavailable = testClockUnavailable();
const START = new Date("2030-01-01T00:00:00Z");
const SUCCESS_PHONE = "254708000001";
const NO_RESPONSE_PHONE = "254708000003";

type Portal = { id: string; token: string };
type ErrorBody = { error: { code: string } };
type PortalSubscription = {
	id: string;
	cancel_at_period_end: boolean;
	items: { unit_amount: number }[];
};
type PortalMethod = { id: string; is_default: boolean };
type PortalMeterUsage = {
	object: string;
	meter_id: string;
	meter_name: string;
	subscription_id: string;
	period_start: number;
	period_end: number;
	measured_usage: number;
	available_credits: number;
	billable_usage: number;
};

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

		afterEach(() => {
			vi.useRealTimers();
			delete app.context.options.customerPortal;
		});

		// STRUCTURAL: body is serialized with JSON.stringify for any route payload.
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

		const subscribed = async (
			customerId: string,
			unitAmount: number,
			pack?: { size: number; quantity: number },
		) => {
			const product = await created<{ id: string }>("/products", {
				name: `Portal routes plan ${crypto.randomUUID().slice(0, 8)}`,
				type: Product.SERVICE,
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: unitAmount,
				...(pack && {
					pricing_model: "PACKAGE",
					transform_quantity: { divide_by: pack.size, round: "NEAREST" },
				}),
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
			return created<{ id: string }>("/subscriptions", {
				customer_id: customerId,
				items: [{ price_id: price.id, quantity: pack?.quantity ?? 1 }],
				collection_method: "SEND_INVOICE",
				days_until_due: 30,
			});
		};

		const portalFor = (customerId: string, expiresIn = 3600) =>
			created<Portal>("/customer_portal/sessions", {
				customer_id: customerId,
				expires_in: expiresIn,
			});

		it("limits portal plan changes to the owner and configured prices, then upgrades now and downgrades at renewal", async () => {
			const owner = await customer();
			const subscription = await subscribed(owner.id, 10000);
			const portal = await portalFor(owner.id);
			const path = (token: string) =>
				"/customer_portal/" + token + "/subscriptions";
			const list = async () =>
				(
					await app.request<{
						data: {
							items: { price_id: string; quantity: number }[];
							plan_changes?: { price_id: string; apply_at: string }[];
							scheduled_plan?: { price_id: string };
							current_period_end: number;
						}[];
					}>("GET", path(portal.token))
				).json.data[0]!;
			const before = await list();
			expect(before.plan_changes ?? []).toHaveLength(0);
			const basic = before.items[0]!.price_id;
			const product = await created<{ id: string }>("/products", {
				name: "Premium " + crypto.randomUUID(),
				type: Product.SERVICE,
			});
			const premium = (
				await created<{ id: string }>("/prices", {
					product_id: product.id,
					unit_amount: 20000,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: BillingInterval.MONTH,
					billing_interval_count: 1,
				})
			).id;
			const usdOnly = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: 2000,
				currency: Currency.USD,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
			const change = (
				token: string,
				from: string,
				to: string,
				apply_at: string,
				extra = {},
			) =>
				app.request(
					"POST",
					path(token) + "/" + subscription.id + "/change_plan",
					{
						from_price_id: from,
						price_id: to,
						apply_at,
						period_end: before.current_period_end,
						quantity: 1,
						...extra,
					},
				);
			const upgrade = () => change(portal.token, basic, premium, "now");
			expect((await upgrade()).status).toBe(409);
			app.context.options.customerPortal = {
				planChanges: [
					...Array.from({ length: 500 }, () => ({
						fromPriceId: basic,
						toPriceId: "price_" + crypto.randomUUID(),
						applyAt: "now" as const,
					})),
					{ fromPriceId: basic, toPriceId: usdOnly.id, applyAt: "now" },
					{ fromPriceId: basic, toPriceId: premium, applyAt: "now" },
					{ fromPriceId: premium, toPriceId: basic, applyAt: "period_end" },
				],
			};
			expect((await list()).plan_changes).toMatchObject([
				{
					price_id: premium,
					apply_at: "now",
					currency: "KES",
					unit_amount: 20000,
				},
			]);
			expect(
				(await change(portal.token, basic, usdOnly.id, "now")).status,
			).toBe(409);
			const foreign = await portalFor((await customer()).id);
			expect((await change(foreign.token, basic, premium, "now")).status).toBe(
				404,
			);
			expect(
				(await change(portal.token, basic, premium, "period_end")).status,
			).toBe(409);
			expect(
				(await change(portal.token, basic, premium, "now", { quantity: 10 }))
					.status,
			).toBe(409);
			const upgraded = await upgrade();
			expect(upgraded.status, JSON.stringify(upgraded.json)).toBe(200);
			expect((await list()).items[0]?.price_id).toBe(premium);
			expect((await upgrade()).status).toBe(409);
			const downgrade = () =>
				change(portal.token, premium, basic, "period_end");
			const scheduled = await downgrade();
			expect(scheduled.status, JSON.stringify(scheduled.json)).toBe(200);
			expect(await list()).toMatchObject({
				items: [{ price_id: premium }],
				scheduled_plan: { price_id: basic },
			});
			expect((await downgrade()).status).toBe(409);
			delete app.context.options.customerPortal;
			expect(await list()).toMatchObject({
				scheduled_plan: {
					price_id: basic,
					unit_amount: 10000,
					period_end: before.current_period_end,
				},
			});
			expect((await downgrade()).status).toBe(409);

			expect((await app.request("DELETE", "/prices/" + basic)).status).toBe(
				200,
			);
			const afterArchive = await list();
			expect(afterArchive.items[0]?.price_id).toBe(premium);
			expect(afterArchive.scheduled_plan).toBeUndefined();
			expect(afterArchive.plan_changes).toBeUndefined();
		});

		it("keeps the merchant's scheduled quantity and start when the trial ends earlier", async () => {
			const owner = await customer();
			const product = await created<{ id: string }>("/products", {
				name: "Trial " + crypto.randomUUID(),
				type: Product.SERVICE,
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: 6000,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
			const trial = await created<{ id: string; trial_end: number }>(
				"/subscriptions",
				{
					customer_id: owner.id,
					items: [{ price_id: price.id, quantity: 1 }],
					trial_period_days: 14,
					collection_method: "SEND_INVOICE",
					days_until_due: 30,
				},
			);
			await created("/subscription_schedules", {
				subscription_id: trial.id,
				phases: [{ items: [{ price_id: price.id, quantity: 3 }] }],
			});
			expect((await app.request("DELETE", "/prices/" + price.id)).status).toBe(
				200,
			);
			const earlier = trial.trial_end - 86400;
			const update = await app.request("PUT", "/subscriptions/" + trial.id, {
				trial_end: earlier,
			});
			expect(update.status, JSON.stringify(update.json)).toBe(200);
			const portal = await portalFor(owner.id);
			const result = await app.request(
				"GET",
				"/customer_portal/" + portal.token + "/subscriptions",
			);
			expect(result.json).toMatchObject({
				data: [
					{
						current_period_end: earlier,
						items: [{ quantity: 1 }],
						scheduled_plan: {
							price_id: price.id,
							quantity: 3,
							unit_amount: 6000,
							period_end: trial.trial_end,
							kind: "upgrade",
						},
					},
				],
			});
		});

		it("returns ordered units separately from billable packages", async () => {
			const buyer = await customer();
			await subscribed(buyer.id, 10000, { size: 100, quantity: 120 });
			const portal = await portalFor(buyer.id);
			const subscriptions = await app.request(
				"GET",
				`/customer_portal/${portal.token}/subscriptions`,
			);
			expect(subscriptions.json).toMatchObject({
				data: [
					{
						items: [
							{
								currency: "KES",
								quantity: 120,
								billable_quantity: 1,
								unit_amount: 10000,
							},
						],
					},
				],
			});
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
			}>("GET", `/payment_intents/${added.json.payment_intent_id}`);
			const { rows: payers } = await app.database.pool.query<{
				phone_number: string;
			}>(
				"select coalesce(a.payer_identifier, pi.metadata->>'_senly_phone_number') as phone_number from payment_intents pi left join payment_attempts a on a.id = pi.latest_attempt_id where pi.id = $1",
				[stripPrefix(added.json.payment_intent_id)],
			);

			expect({
				added: [added.status, added.json.object, added.json.status],
				masked: added.json.phone_number.includes("9012"),
				repeatedSameIntent:
					repeated.json.payment_intent_id === added.json.payment_intent_id,
				listed: listed.json.data.map((method) => [
					method.id,
					method.is_default,
				]),
				intent: [intent.json.amount, payers[0]?.phone_number],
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
				data: { id: string; token?: string; url?: string }[];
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

		const clockedCustomer = async () => {
			seq += 1;
			const clock = await app.clock(`portal pay ${seq}`, START);
			return {
				clock,
				customer: await app.customer(
					clock.id,
					`25471600${String(seq).padStart(4, "0")}`,
				),
			};
		};

		const promptsOn = async (clockId: string) => {
			const { rows } = await app.database.pool.query<{ prompts: number }>(
				"select count(*)::int as prompts from jsonb_object_keys((select simulated_results from test_clocks where id = $1))",
				[stripPrefix(clockId)],
			);
			return rows[0]?.prompts ?? 0;
		};

		const intentsOfInvoice = async (invoiceId: string) => {
			const { rows } = await app.database.pool.query<{
				amount: number;
				phone_number: string;
				status: string;
			}>(
				"select pi.amount, coalesce(a.payer_identifier, pi.metadata->>'_senly_phone_number') as phone_number, pi.status from payment_intents pi left join payment_attempts a on a.id = pi.latest_attempt_id where pi.invoice_id = $1 order by pi.created_at",
				[stripPrefix(invoiceId)],
			);
			return rows;
		};

		const openInvoice = async (token: string) => {
			const invoices = await app.request<{
				data: {
					id: string;
					status: string;
					amount_due: number;
					due_date: number;
					pay_url: string | null;
				}[];
			}>("GET", `/customer_portal/${token}/invoices`);
			const [invoice] = invoices.json.data;
			if (!invoice) throw new Error("the portal lists no invoice");
			return invoice;
		};

		it("offers payment for an overdue invoice until it becomes uncollectible", async () => {
			const { clock, customer: payer } = await clockedCustomer();
			await subscribed(payer.id, 12_500);
			const overdue = new Date("2030-01-31T12:00:00Z");
			await app.advance(clock.id, overdue);
			const portal = await portalFor(payer.id);
			const base = `/customer_portal/${portal.token}`;
			const invoice = await openInvoice(portal.token);
			expect(invoice.due_date).toBeLessThan(overdue.getTime() / 1000);
			expect(invoice).toMatchObject({
				status: "OPEN",
				pay_url: expect.any(String),
			});
			const pay = () =>
				app.request<ErrorBody>("POST", `${base}/invoices/${invoice.id}/pay`);
			expect((await pay()).status).toBe(200);
			expect((await app.request("GET", base)).json).toMatchObject({
				open_invoice_count: 1,
				amounts_due: { KES: 12_500 },
			});

			await created(`/invoices/${invoice.id}/mark_uncollectible`, {});
			expect(await openInvoice(portal.token)).toMatchObject({
				id: invoice.id,
				status: "UNCOLLECTIBLE",
				pay_url: null,
			});
			const summary = await app.request("GET", base);
			expect(summary.json).toMatchObject({
				open_invoice_count: 0,
				amount_due: 0,
			});
			expect(summary.json.amounts_due).toEqual({});
			const rejected = await pay();
			expect(rejected.status).toBe(409);
			expect(rejected.json.error.code).toBe("INVOICE_NOT_PAYABLE");
		}, 120_000);

		it("a customer pays an own open invoice from the portal via its pay token, exactly one M-PESA prompt goes out and the invoice shows PAID", async () => {
			const { clock, customer: payer } = await clockedCustomer();
			await subscribed(payer.id, 12_500);
			const portal = await portalFor(payer.id);
			const invoice = await openInvoice(portal.token);

			const payToken = await app.request<{
				object: string;
				token: string;
				pay_url: string;
				invoice_id: string;
				invoice_status: string;
				currency: string;
				amount_due: number;
			}>("POST", `/customer_portal/${portal.token}/invoices/${invoice.id}/pay`);
			const paid = await app.request<{
				object: string;
				status: string;
				invoice_status: string;
			}>("POST", `/pay/${payToken.json.token}`, {
				payment_method: {
					type: "mobile_money",
					network: "mpesa",
					phone: SUCCESS_PHONE,
				},
			});
			const settled = await app.waitFor(
				() => openInvoice(portal.token),
				(row) => row.status === "PAID",
			);
			const again = await app.request<ErrorBody>(
				"POST",
				`/customer_portal/${portal.token}/invoices/${invoice.id}/pay`,
			);

			expect({
				before: [invoice.status, invoice.amount_due],
				payToken: [
					payToken.status,
					payToken.json.object,
					payToken.json.invoice_id,
					payToken.json.invoice_status,
					payToken.json.currency,
					payToken.json.amount_due,
					payToken.json.token.length > 0,
				],
				paid: [paid.status, paid.json.object, paid.json.status],
				after: [settled.status, settled.amount_due],
				intents: await intentsOfInvoice(invoice.id),
				prompts: await promptsOn(clock.id),
				safaricomCalls: app.safaricomCalls().length,
				paidAgain: [again.status, again.json.error.code],
			}).toEqual({
				before: ["OPEN", 12_500],
				payToken: [
					200,
					"invoice_pay_token",
					invoice.id,
					"OPEN",
					"KES",
					12_500,
					true,
				],
				paid: [202, "payment_attempt", "pending"],
				after: ["PAID", 0],
				intents: [
					{
						amount: 12_500,
						phone_number: `+${SUCCESS_PHONE}`,
						status: PaymentIntentStatus.SUCCEEDED,
					},
				],
				prompts: 1,
				safaricomCalls: 0,
				paidAgain: [409, "INVOICE_NOT_PAYABLE"],
			});
		}, 120_000);

		it("three simultaneous pay requests for one open invoice send one prompt and make one payment intent", async () => {
			const { clock, customer: payer } = await clockedCustomer();
			await subscribed(payer.id, 12_500);
			const portal = await portalFor(payer.id);
			const invoice = await openInvoice(portal.token);
			const payToken = await app.request<{ token: string }>(
				"POST",
				`/customer_portal/${portal.token}/invoices/${invoice.id}/pay`,
			);

			const answers = await Promise.all(
				Array.from({ length: 3 }, () =>
					app.request<{ status: string }>(
						"POST",
						`/pay/${payToken.json.token}`,
						{
							payment_method: {
								type: "mobile_money",
								network: "mpesa",
								phone: NO_RESPONSE_PHONE,
							},
						},
					),
				),
			);
			await app.waitFor(
				() => promptsOn(clock.id),
				(count) => count >= 1,
			);

			expect(
				answers.map((answer) => [answer.status, answer.json.status]),
			).toEqual([
				[202, "pending"],
				[202, "pending"],
				[202, "pending"],
			]);
			expect(await intentsOfInvoice(invoice.id)).toHaveLength(1);
			expect(await promptsOn(clock.id)).toBe(1);
		}, 120_000);

		it("a link used after its end time answers 401 CUSTOMER_PORTAL_SESSION_EXPIRED on every route and sends no prompt", async () => {
			const { clock, customer: payer } = await clockedCustomer();
			await subscribed(payer.id, 12_500);
			const portal = await portalFor(payer.id, 300);
			const invoice = await openInvoice(portal.token);
			const session = await app.request<{ expires_at: number }>(
				"GET",
				`/customer_portal/sessions/${portal.id}`,
			);
			const endsAt = session.json.expires_at * 1000;
			const base = `/customer_portal/${portal.token}`;
			const read = () =>
				Promise.all([
					app.request<ErrorBody>("GET", base),
					app.request<ErrorBody>("GET", `${base}/invoices`),
					app.request<ErrorBody>("GET", `${base}/usage`),
				]);
			const pay = () =>
				app.request<ErrorBody>("POST", `${base}/invoices/${invoice.id}/pay`, {
					phone_number: SUCCESS_PHONE,
				});

			vi.useFakeTimers({ toFake: ["Date"] });
			vi.setSystemTime(new Date(endsAt - 1_000));
			const lastSecond = await read();
			vi.setSystemTime(new Date(endsAt));
			const expired = [...(await read()), await pay()];
			vi.useRealTimers();

			expect(lastSecond.map((answer) => answer.status)).toEqual([
				200, 200, 200,
			]);
			expect(
				expired.map((answer) => [answer.status, answer.json.error.code]),
			).toEqual(
				Array.from({ length: 4 }, () => [
					401,
					"CUSTOMER_PORTAL_SESSION_EXPIRED",
				]),
			);
			expect(expired[0]?.json.error).toMatchObject({
				context: { expires_at: session.json.expires_at },
			});
			expect(await intentsOfInvoice(invoice.id)).toEqual([]);
			expect(await promptsOn(clock.id)).toBe(0);
		}, 120_000);

		it("a metered subscription with recorded usage and credits shows its measured, available and billable amounts", async () => {
			seq += 1;
			const metered = await created<{ id: string; external_id: string }>(
				"/customers",
				{
					email: `portal-usage-${seq}-${crypto.randomUUID().slice(0, 8)}@example.co.ke`,
					first_name: "Wafula",
					phone_number: `+25471500${String(seq).padStart(4, "0")}`,
					external_id: `portal-usage-${crypto.randomUUID()}`,
				},
			);
			const key = crypto.randomUUID().slice(0, 8);
			const meter = await created<{
				id: string;
				name: string;
				event_name: string;
			}>("/meters", {
				name: `Portal calls ${key}`,
				slug: `portal_calls_${key}`,
				event_name: `portal.calls.${key}`,
				aggregation: "SUM",
				aggregation_property: "quantity",
			});
			const product = await created<{ id: string }>("/products", {
				name: `Portal metered ${key}`,
				type: Product.SERVICE,
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				meter_id: meter.id,
				unit_amount: 100,
				currency: Currency.KES,
				type: Price.METERED,
				pricing_model: "PER_UNIT",
				usage_aggregation: "SUM",
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
			const subscription = await created<{
				id: string;
				current_period_start: number;
				current_period_end: number;
			}>("/subscriptions", {
				customer_id: metered.id,
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: "SEND_INVOICE",
				days_until_due: 30,
			});
			const portal = await portalFor(metered.id);
			const read = () =>
				app.request<{ data: PortalMeterUsage[] }>(
					"GET",
					`/customer_portal/${portal.token}/usage`,
				);

			const quiet = await read();
			await Promise.all(
				[30, 45, 25].map((quantity) =>
					created("/meter_events", {
						external_customer_id: metered.external_id,
						event_name: meter.event_name,
						properties: { quantity },
						idempotency_key: `portal-usage-${crypto.randomUUID()}`,
					}),
				),
			);
			await app.context.internalAdapter.insertCustomerMeterCredit({
				customer_id: metered.id,
				meter_id: meter.id,
				amount: 40,
			});
			const partlyCovered = await app.waitFor(
				read,
				(answer) => answer.json.data[0]?.measured_usage === 100,
			);

			const usage = (amounts: {
				measured: number;
				available: number;
				billable: number;
			}): PortalMeterUsage => ({
				object: "meter_usage",
				meter_id: meter.id,
				meter_name: meter.name,
				subscription_id: subscription.id,
				period_start: subscription.current_period_start,
				period_end: subscription.current_period_end,
				measured_usage: amounts.measured,
				available_credits: amounts.available,
				billable_usage: amounts.billable,
			});
			await app.context.internalAdapter.insertCustomerMeterCredit({
				customer_id: metered.id,
				meter_id: meter.id,
				amount: 100,
			});
			const covered = await read();

			expect(quiet.json.data).toEqual([
				usage({ measured: 0, available: 0, billable: 0 }),
			]);
			expect(partlyCovered.json.data).toEqual([
				usage({ measured: 100, available: 0, billable: 60 }),
			]);
			expect(covered.json.data).toEqual([
				usage({ measured: 100, available: 40, billable: 0 }),
			]);
		}, 120_000);
	},
);
