import {
	BenefitGrantStatus,
	CheckoutSessionStatus,
	EventsEnum,
	PaymentIntentStatus,
	Product,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type {
	JsonObject,
	TestClockApp,
} from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
	WEBHOOK_URL,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const START = new Date("2030-01-01T00:00:00Z");
const UNIT_AMOUNT = 50_000;
const SUCCESS_PHONE = "254708000001";
const NO_RESPONSE_PHONE = "254708000003";
const CANCEL_PHONE = "254708000004";
const FAILED_STATUSES: string[] = [
	PaymentIntentStatus.FAILED,
	PaymentIntentStatus.CANCELED,
];

type Session = {
	id: string;
	status: string;
	public_token: string;
	payment_intent_id: string | null;
	test_clock_id: string | null;
	line_items: { price_id: string }[];
};
type PublicLineItem = {
	price_id: string;
	description: string;
	quantity: number;
	unit_amount: number | null;
	amount: number;
	tax_amount: number;
};
type PublicSession = {
	id: string;
	status: string;
	public_token: string;
	line_items: PublicLineItem[];
	currency: string | null;
	amount_subtotal: number;
	amount_tax: number;
	amount_total: number;
	payment: {
		status: string;
		failure_code: string | null;
		failure_message: string | null;
	} | null;
};
type PaymentIntent = {
	id: string;
	status: string;
	amount: number;
	latest_attempt: {
		payer: { type: string; display: string } | null;
	} | null;
	description: string | null;
	customer_id: string;
	metadata: JsonObject;
};
type ErrorBody = {
	error: {
		code: string;
		message: string;
		context?: JsonObject;
		action?: string;
		agent?: {
			retry: string;
			needs_customer: boolean;
			instruction: string;
		};
	};
};

describe.skipIf(skip !== null)(
	"POST /checkout/sessions/public/:token/pay (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;
		let seq = 0;

		beforeAll(async () => {
			app = await createTestClockApp();
			const endpoint = await app.request("POST", "/webhook-endpoints", {
				url: WEBHOOK_URL,
				enabled_events: [EventsEnum.CHECKOUT_SESSION_COMPLETED],
				api_version: DEFAULT_VERSION,
			});
			expect(endpoint.status, JSON.stringify(endpoint.json)).toBe(201);
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const created = async <T extends { id: string }>(
			path: string,
			body: JsonObject,
		): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect(
				[200, 201],
				`${path}: ${result.status} ${JSON.stringify(result.json)}`,
			).toContain(result.status);
			return result.json;
		};

		const openSession = async ({
			mode = "PAYMENT",
			quantity = 2,
			unitAmount = UNIT_AMOUNT,
			tax,
			transformQuantity,
			withBenefit = false,
			allowPromotionCodes,
		}: {
			mode?: "PAYMENT" | "SUBSCRIPTION";
			quantity?: number;
			unitAmount?: number;
			tax?: number;
			transformQuantity?: {
				divide_by: number;
				round?: "UP" | "DOWN" | "NEAREST";
			};
			withBenefit?: boolean;
			allowPromotionCodes?: boolean;
		} = {}) => {
			seq += 1;
			const clock = await app.clock(`checkout pay ${seq}`, START);
			const customer = await app.customer(
				clock.id,
				`25471200${String(seq).padStart(4, "0")}`,
			);
			const productBody: JsonObject = {
				name: `Field guide ${seq}`,
				type: Product.SERVICE,
			};
			if (tax !== undefined) productBody.tax = tax;
			const product = await created<{ id: string; name: string }>(
				"/products",
				productBody,
			);
			const priceBody: JsonObject =
				mode === "PAYMENT"
					? {
							product_id: product.id,
							currency: "KES",
							unit_amount: unitAmount,
							type: "ONE_TIME",
						}
					: {
							product_id: product.id,
							currency: "KES",
							unit_amount: unitAmount,
							type: "RECURRING",
							billing_interval: "MONTH",
							billing_interval_count: 1,
						};
			if (transformQuantity !== undefined) {
				priceBody.pricing_model = "PACKAGE";
				priceBody.transform_quantity = transformQuantity;
			}
			const price = await created("/prices", priceBody);
			const benefit = withBenefit
				? await created("/benefits", {
						type: "FEATURE_FLAG",
						name: `Guide access ${seq}`,
						slug: `guide-access-${seq}-${crypto.randomUUID().slice(0, 8)}`,
						properties: { flag: `guide-${seq}` },
					})
				: null;
			if (benefit) {
				await created(`/products/${product.id}/benefits`, {
					benefit_id: benefit.id,
				});
			}
			const session = await created<Session>("/checkout/sessions", {
				mode,
				customer_id: customer.id,
				success_url: "/thanks",
				cancel_url: "/cancel",
				line_items: [{ price_id: price.id, quantity }],
				checkout: { base_url: "https://shop.example.co.ke" },
				allow_promotion_codes: allowPromotionCodes ?? false,
			});
			expect(session.public_token).toEqual(expect.any(String));
			return { clock, customer, product, benefit, session };
		};

		const pay = <T = JsonObject>(token: string, body: JsonObject) =>
			app.request<T>("POST", `/checkout/sessions/public/${token}/pay`, body);

		const publicSession = async (token: string) =>
			(
				await app.request<PublicSession>(
					"GET",
					`/checkout/sessions/public/${token}`,
				)
			).json;

		const privateSession = async (id: string) =>
			(await app.request<Session>("GET", `/checkout/sessions/${id}`)).json;

		const intentsFor = async (sessionId: string) => {
			const { rows } = await app.database.pool.query<{
				id: string;
				status: string;
			}>(
				`select id, status from payment_intents
				  where metadata->>'checkout_session_id' = $1 order by created_at`,
				[sessionId],
			);
			return rows;
		};

		const pushesOn = async (clockId: string) => {
			const { rows } = await app.database.pool.query<{
				simulated_results: JsonObject | null;
			}>("select simulated_results from test_clocks where id = $1", [
				stripPrefix(clockId),
			]);
			return Object.keys(rows[0]?.simulated_results ?? {}).length;
		};

		const waitForFailedPayment = (token: string) =>
			app.waitFor(
				() => publicSession(token),
				(row) => FAILED_STATUSES.includes(row.payment?.status ?? ""),
			);

		it("completes the session, charges the line item total and grants the benefit", async () => {
			const { customer, product, benefit, session } = await openSession({
				withBenefit: true,
				quantity: 2,
			});

			const paid = await pay(session.public_token, {
				phone_number: `0${SUCCESS_PHONE.slice(3)}`,
			});
			expect(paid.status, JSON.stringify(paid.json)).toBe(202);
			expect(paid.json).toEqual({
				object: "payment_attempt",
				status: "pending",
				checkout_session_status: "OPEN",
				payment_attempt: {
					type: "mobile_money",
					id: expect.any(String),
					stage: "awaiting_approval",
					network: "mpesa",
					reference: null,
					expires_at: expect.any(String),
					server_time: expect.any(String),
				},
			});
			expect(JSON.stringify(paid.json)).not.toContain(SUCCESS_PHONE.slice(3));

			const completed = await app.waitFor(
				async () =>
					(
						await app.request<Session>(
							"GET",
							`/checkout/sessions/${session.id}`,
						)
					).json,
				(row) => row.status === CheckoutSessionStatus.COMPLETE,
			);
			expect(completed.payment_intent_id).toEqual(expect.any(String));

			const intent = (
				await app.request<PaymentIntent>(
					"GET",
					`/payment_intents/${completed.payment_intent_id}`,
				)
			).json;
			expect(intent).toMatchObject({
				status: PaymentIntentStatus.SUCCEEDED,
				amount: UNIT_AMOUNT * 2,
				customer_id: customer.id,
				metadata: { checkout_session_id: session.id },
			});
			expect(intent.latest_attempt?.payer).toEqual({
				type: "phone",
				display: "07••••0001",
			});
			expect(intent.description).toBe(product.name);

			const after = (
				await app.request<{ phone_number: string }>(
					"GET",
					`/customers/${customer.id}`,
				)
			).json;
			expect(after.phone_number).toBe(customer.phone_number);

			const grants = await app.waitFor(
				() =>
					app.context.internalAdapter.findBenefitGrantsByPaymentIntent(
						stripPrefix(intent.id),
					),
				(rows) => rows.some((row) => row.status === BenefitGrantStatus.GRANTED),
			);
			expect(grants.map((grant) => grant.benefit_id)).toEqual([benefit!.id]);

			const hooks = await app.waitFor(
				async () =>
					app
						.webhooks()
						.filter(
							(hit) => hit.type === EventsEnum.CHECKOUT_SESSION_COMPLETED,
						),
				(rows) =>
					rows.some((hit) => JSON.stringify(hit.body).includes(session.id)),
			);
			expect(hooks.length).toBeGreaterThan(0);

			const view = await publicSession(session.public_token);
			expect(view).toEqual({
				object: "checkout_session",
				status: CheckoutSessionStatus.COMPLETE,
			});
			expect(JSON.stringify(view)).not.toContain(SUCCESS_PHONE.slice(3));

			const attemptView = await app.request<{
				object: string;
				payment_attempt: {
					type: string;
					stage: string;
					network: string;
					reference: string | null;
				} | null;
			}>("GET", `/checkout/sessions/public/${session.public_token}/attempt`);
			expect(attemptView.status).toBe(200);
			expect(attemptView.json.payment_attempt).toMatchObject({
				type: "mobile_money",
				stage: "succeeded",
				network: "mpesa",
			});
			expect(JSON.stringify(attemptView.json)).not.toContain(
				SUCCESS_PHONE.slice(3),
			);
			expect(JSON.stringify(attemptView.json)).not.toContain('"payer"');

			const again = await pay<ErrorBody>(session.public_token, {
				phone_number: SUCCESS_PHONE,
			});
			expect(again.status, JSON.stringify(again.json)).toBe(410);
			expect(again.json.error).toMatchObject({
				code: "CHECKOUT_SESSION_NOT_PAYABLE",
				message: "This checkout session is already paid.",
				context: { reason: "complete" },
			});
			expect(again.json.error.action).toBeUndefined();
			expect(again.json.error.agent).toBeUndefined();
			expect(app.safaricomCalls()).toHaveLength(0);
		}, 120_000);

		it.each(["PAYMENT", "SUBSCRIPTION"] as const)(
			"completes a %s session opened before its product was deactivated",
			async (mode) => {
				const { product, session } = await openSession({ mode, quantity: 1 });
				const deactivated = await app.request<{ active: boolean }>(
					"PUT",
					`/products/${product.id}`,
					{ active: false },
				);
				expect(deactivated.status, JSON.stringify(deactivated.json)).toBe(200);

				const paid = await pay(session.public_token, {
					phone_number: SUCCESS_PHONE,
				});
				expect(paid.status, JSON.stringify(paid.json)).toBe(202);

				const completed = await app.waitFor(
					() => privateSession(session.id),
					(row) => row.status === CheckoutSessionStatus.COMPLETE,
				);
				expect(completed.payment_intent_id).toEqual(expect.any(String));
			},
			120_000,
		);

		it("completes a SUBSCRIPTION session and starts its subscription", async () => {
			const { session } = await openSession({ mode: "SUBSCRIPTION" });

			const paid = await pay(session.public_token, {
				phone_number: SUCCESS_PHONE,
			});
			expect(paid.status, JSON.stringify(paid.json)).toBe(202);

			const completed = await app.waitFor(
				() =>
					app.request<Session & { subscription_id: string | null }>(
						"GET",
						`/checkout/sessions/${session.id}`,
					),
				(result) => result.json.status === CheckoutSessionStatus.COMPLETE,
			);
			const subscriptionId = completed.json.subscription_id;
			expect(subscriptionId).toEqual(expect.any(String));
			const subscription = await app.request<{ status: string }>(
				"GET",
				`/subscriptions/${subscriptionId}`,
			);
			expect(subscription.json.status).toBe("ACTIVE");
		}, 120_000);

		it("adds product VAT to the charge and books it to VAT_PAYABLE", async () => {
			const { session } = await openSession({ quantity: 2, tax: 16 });

			const paid = await pay(session.public_token, {
				phone_number: SUCCESS_PHONE,
			});
			expect(paid.status, JSON.stringify(paid.json)).toBe(202);

			await app.waitFor(
				() => publicSession(session.public_token),
				(row) => row.status === CheckoutSessionStatus.COMPLETE,
			);
			const intentId = (await privateSession(session.id)).payment_intent_id;
			if (!intentId) throw new Error("the completed session has no payment");
			const intent = (
				await app.request<PaymentIntent>("GET", `/payment_intents/${intentId}`)
			).json;
			expect(intent.amount).toBe(116_000);

			const { rows: legs } = await app.database.pool.query<{
				account: string;
				direction: string;
				amount: number;
			}>(
				`select account, direction, amount from ledger_entries
				  where source_type = 'payment_intent' and source_id in ($1, $2)
				  order by account, direction`,
				[intentId, stripPrefix(intentId)],
			);
			expect(
				legs.map((leg) => [leg.account, leg.direction, Number(leg.amount)]),
			).toEqual([
				["PROVIDER_CLEARING", "DEBIT", 116_000],
				["REVENUE", "CREDIT", UNIT_AMOUNT * 2],
				["VAT_PAYABLE", "CREDIT", 16_000],
			]);
			expect(await app.ledgerViolations()).toEqual([]);
		}, 120_000);

		it("shows the buyer each line and the total, and refuses to charge a total that a promotion code left off whole shillings", async () => {
			const { product, session } = await openSession({
				quantity: 3,
				unitAmount: 1_500,
				allowPromotionCodes: true,
			});
			const promoCode = `HALFBOB${seq}`;
			await created("/discounts", {
				code: promoCode,
				type: "FIXED_AMOUNT",
				amount_off: 50,
				currency: "KES",
				minimum_amount: 0,
				maximum_discount_amount: 0,
				applies_to_all_products: true,
				applies_to_all_prices: true,
			});
			const applied = await app.request(
				"POST",
				`/checkout/sessions/public/${session.public_token}/discount`,
				{ code: promoCode },
			);
			expect(applied.status, JSON.stringify(applied.json)).toBe(200);
			const [line] = (await privateSession(session.id)).line_items;

			const view = await publicSession(session.public_token);
			expect(view).toMatchObject({
				currency: "KES",
				amount_subtotal: 4_500,
				amount_discount: 50,
				amount_total: 4_450,
			});
			expect(view.line_items).toEqual([
				expect.objectContaining({
					price_id: line?.price_id,
					description: product.name,
					quantity: 3,
					unit_amount: 1_500,
					amount: 4_500,
				}),
			]);

			const paid = await pay<ErrorBody>(session.public_token, {
				phone_number: "254711000101",
			});
			expect(paid.status, JSON.stringify(paid.json)).toBe(400);
			expect(paid.json.error).toMatchObject({
				code: "INVALID_AMOUNT",
				context: { amount: view.amount_total },
			});
			expect(paid.json.error.message).toContain("KES 44.50");
			expect((await privateSession(session.id)).payment_intent_id).toBeNull();
		}, 120_000);

		it("keeps the customer, the payment intent and the session metadata out of the public view", async () => {
			const { customer, session } = await openSession({ tax: 16 });
			const paid = await pay(session.public_token, {
				phone_number: "254711000102",
			});
			expect(paid.status, JSON.stringify(paid.json)).toBe(202);
			const { payment_intent_id } = await privateSession(session.id);
			expect(payment_intent_id).toEqual(expect.any(String));

			const view = await publicSession(session.public_token);
			expect(view).not.toHaveProperty("customer_id");
			expect(view).not.toHaveProperty("customer_email");
			expect(view).not.toHaveProperty("test_clock_id");
			expect(view).not.toHaveProperty("payment_intent_id");
			expect(view).not.toHaveProperty("metadata");
			expect(view).not.toHaveProperty("payer");
			const body = JSON.stringify(view);
			expect(body).not.toContain(customer.id);
			expect(body).not.toContain(String(payment_intent_id));
			expect(body).not.toContain("_senly_");
			expect(body).not.toContain("711000102");
		}, 120_000);

		it("books the VAT the buyer was charged when the product tax changes before the payment settles", async () => {
			const { clock, product, session } = await openSession({
				quantity: 2,
				tax: 16,
			});

			const queued = await app.request(
				"POST",
				`/test_clocks/${clock.id}/outcomes`,
				{
					outcomes: [
						{ kind: "payment", network: "mpesa", outcome: "no_response" },
					],
				},
			);
			expect(queued.status, JSON.stringify(queued.json)).toBe(200);

			const paid = await pay(session.public_token, {
				phone_number: "254711000077",
			});
			expect(paid.status, JSON.stringify(paid.json)).toBe(202);
			await app.waitFor(
				() => pushesOn(clock.id),
				(count) => count === 1,
			);

			await app.database.pool.query(
				"update products set tax = 30 where id = $1",
				[stripPrefix(product.id)],
			);
			await app.database.pool.query(
				`update test_clocks
				    set simulated_results = (
				      select jsonb_object_agg(key, jsonb_set(value, '{outcome}', '"success"'))
				        from jsonb_each(simulated_results::jsonb)
				    )
				  where id = $1`,
				[stripPrefix(clock.id)],
			);
			await app.advance(clock.id, new Date(START.getTime() + 10 * 60_000));

			await app.waitFor(
				() => publicSession(session.public_token),
				(row) => row.status === CheckoutSessionStatus.COMPLETE,
			);
			const intentId = (await privateSession(session.id)).payment_intent_id;
			if (!intentId) throw new Error("the completed session has no payment");

			const { rows: legs } = await app.database.pool.query<{
				account: string;
				direction: string;
				amount: number;
			}>(
				`select account, direction, amount from ledger_entries
				  where source_type = 'payment_intent' and source_id in ($1, $2)
				  order by account, direction`,
				[intentId, stripPrefix(intentId)],
			);
			expect(
				legs.map((leg) => [leg.account, leg.direction, Number(leg.amount)]),
			).toEqual([
				["PROVIDER_CLEARING", "DEBIT", 116_000],
				["REVENUE", "CREDIT", 100_000],
				["VAT_PAYABLE", "CREDIT", 16_000],
			]);
			expect(await app.ledgerViolations()).toEqual([]);
		}, 180_000);

		it.each([
			["PAYMENT", 25, { divide_by: 10 }, 3000],
			["PAYMENT", 12, { divide_by: 10, round: "NEAREST" }, 1000],
			["SUBSCRIPTION", 12, { divide_by: 10, round: "NEAREST" }, 1000],
		] as const)(
			"%s checkout shows and charges the package total for %i units",
			async (mode, quantity, transformQuantity, amount) => {
				const { session } = await openSession({
					mode,
					quantity,
					unitAmount: 1000,
					transformQuantity,
				});
				expect(await publicSession(session.public_token)).toMatchObject({
					currency: "KES",
					amount_total: amount,
					line_items: [{ quantity, unit_amount: null, amount }],
				});

				const paid = await pay(session.public_token, {
					phone_number: NO_RESPONSE_PHONE,
				});
				expect(paid.status, JSON.stringify(paid.json)).toBe(202);
				const { payment_intent_id } = await privateSession(session.id);
				const charged = await app.request<PaymentIntent>(
					"GET",
					`/payment_intents/${payment_intent_id}`,
				);
				expect(charged.json).toMatchObject({ currency: "KES", amount });
			},
			120_000,
		);

		it("refuses a session that belongs to an agent order", async () => {
			const { clock, session } = await openSession();
			const owner = await app.customer(clock.id, "254713000001");
			const method = await created("/payment_methods", {
				customer_id: owner.id,
				phone_number: "+254713000001",
				provider: "DARAJA",
			});
			const [line] = (
				await app.request<{ line_items: { price_id: string }[] }>(
					"GET",
					`/checkout/sessions/${session.id}`,
				)
			).json.line_items;
			const identity = await created("/agents/identities", {
				name: "Shopping agent",
			});
			const policy = await created("/agents/policies", {
				agent_identity_id: identity.id,
				name: "Up to KES 5,000",
				limits: [{ currency: "KES", max_amount: 500_000 }],
			});
			const quote = await created("/agents/quotes", {
				agent_identity_id: identity.id,
				customer_id: owner.id,
				authorization_policy_id: policy.id,
				line_items: [{ price_id: line?.price_id, quantity: 1 }],
			});
			const order = await created("/agents/orders", { quote_id: quote.id });
			await created(`/agents/orders/${order.id}/approve`, {
				approved_by_type: "human",
				approved_by_id: "operator-1",
			});
			const checkout = (
				await app.request<{ checkout_session: Session }>(
					"POST",
					`/agents/orders/${order.id}/checkout_session`,
					{
						payment_method_id: method.id,
						success_url: "/success",
						cancel_url: "/cancel",
						checkout: { base_url: "https://shop.example.co.ke" },
					},
				)
			).json.checkout_session;
			expect(checkout.public_token).toEqual(expect.any(String));
			const before = await intentsFor(checkout.id);

			const refused = await pay<ErrorBody>(checkout.public_token, {
				phone_number: SUCCESS_PHONE,
			});
			expect(refused.status, JSON.stringify(refused.json)).toBe(409);
			expect(refused.json.error.code).toBe("CHECKOUT_SESSION_NOT_PAYABLE");
			expect(refused.json.error.message).toMatch(/agent order/i);
			expect(refused.json.error.context).toEqual({ reason: "agent_order" });
			expect(refused.json.error.action).toBeUndefined();
			expect(refused.json.error.agent).toBeUndefined();
			expect(await intentsFor(checkout.id)).toEqual(before);
		}, 120_000);

		it("keeps the session open after a cancelled prompt and lets the buyer pay again", async () => {
			const { session } = await openSession({ quantity: 1 });

			const first = await pay(session.public_token, {
				phone_number: CANCEL_PHONE,
			});
			expect(first.status, JSON.stringify(first.json)).toBe(202);

			const failed = await waitForFailedPayment(session.public_token);
			expect(failed.status).toBe(CheckoutSessionStatus.OPEN);
			expect(failed.payment).toEqual({
				status: PaymentIntentStatus.FAILED,
				failure_code: "transaction_cancelled",
				failure_message:
					"The payment was cancelled on the phone. Start the payment again to pay.",
			});
			expect(JSON.stringify(failed)).not.toContain(CANCEL_PHONE.slice(3));
			const firstIntentId = (await privateSession(session.id))
				.payment_intent_id;
			const firstIntent = await app.request<{
				latest_attempt: { last_error: unknown } | null;
			}>("GET", `/payment_intents/${firstIntentId}`);
			expect(firstIntent.json.latest_attempt?.last_error).toEqual({
				type: "payment_error",
				code: "transaction_cancelled",
				message: "The customer cancelled the M-PESA prompt on the phone.",
				action:
					"Show the customer message and let the buyer start a new attempt.",
				agent: {
					retry: "new_attempt",
					needs_customer: true,
					instruction:
						"Confirm a new attempt on this payment intent with POST /payment_intents/:id/confirm when the buyer asks to pay again.",
				},
				url: "https://senly.dev/docs/errors/transaction-cancelled",
				provider_code: "1032",
				timestamp: expect.any(String),
			});

			const second = await pay(session.public_token, {
				phone_number: SUCCESS_PHONE,
			});
			expect(second.status, JSON.stringify(second.json)).toBe(202);

			const completed = await app.waitFor(
				() => publicSession(session.public_token),
				(row) => row.status === CheckoutSessionStatus.COMPLETE,
			);
			expect(completed).toEqual({
				object: "checkout_session",
				status: CheckoutSessionStatus.COMPLETE,
			});
			const finalSession = await privateSession(session.id);
			expect(finalSession.payment_intent_id).not.toBe(firstIntentId);
			expect(await intentsFor(stripPrefix(session.id))).toHaveLength(0);
			expect(await intentsFor(session.id)).toHaveLength(2);
		}, 120_000);

		it("lets exactly one of two racing pays claim the session", async () => {
			const { clock, session } = await openSession();
			const holder = await app.database.pool.connect();
			let results: Awaited<ReturnType<typeof pay>>[];
			try {
				await holder.query("begin");
				await holder.query(
					"select id from checkout_sessions where id = $1 for update",
					[stripPrefix(session.id)],
				);
				const racing = Promise.all([
					pay(session.public_token, { phone_number: NO_RESPONSE_PHONE }),
					pay(session.public_token, { phone_number: NO_RESPONSE_PHONE }),
				]);
				await app.waitFor(
					async () => {
						const { rows } = await app.database.pool.query<{
							count: string;
						}>(
							`select count(*) from pg_stat_activity
							  where wait_event_type = 'Lock' and datname = current_database() and query ilike 'update%checkout_sessions%'`,
						);
						return Number(rows[0]?.count ?? 0);
					},
					(waiting) => waiting === 2,
				);
				await holder.query("commit");
				results = await racing;
			} finally {
				holder.release();
			}

			expect(
				results.map((result) => result.status),
				JSON.stringify(results.map((result) => result.json)),
			).toEqual([202, 202]);
			expect(await intentsFor(session.id)).toHaveLength(1);
			await app.waitFor(
				() => pushesOn(clock.id),
				(count) => count >= 1,
			);
			expect(await pushesOn(clock.id)).toBe(1);
		}, 120_000);

		it("keeps the first phone when another request arrives before the subscription payment is linked", async () => {
			const { session, clock } = await openSession({ mode: "SUBSCRIPTION" });
			const store = app.context.internalAdapter;
			const pending = store.findPendingSubscriptionInvoices.bind(store);
			const linked = Promise.withResolvers<void>();
			const resume = Promise.withResolvers<void>();
			let paused = false;
			const spy = vi
				.spyOn(store, "findPendingSubscriptionInvoices")
				.mockImplementation(async (id) => {
					const invoices = await pending(id);
					if (
						!paused &&
						invoices.some((invoice) => invoice.status === "OPEN")
					) {
						const { rows } = await app.database.pool.query(
							"select subscription_id from checkout_sessions where id = $1",
							[stripPrefix(session.id)],
						);
						if (rows[0]?.subscription_id) {
							paused = true;
							linked.resolve();
							await resume.promise;
						}
					}
					return invoices;
				});
			const first = pay(session.public_token, {
				phone_number: NO_RESPONSE_PHONE,
			});
			try {
				await Promise.race([linked.promise, first]);
				expect(paused).toBe(true);
				const other = await pay(session.public_token, {
					phone_number: SUCCESS_PHONE,
				});
				expect(other).toMatchObject({
					status: 409,
					json: { error: { code: "PAYMENT_IN_PROGRESS" } },
				});
			} finally {
				resume.resolve();
				spy.mockRestore();
				await first;
			}
			expect((await first).status).toBe(202);
			await app.waitFor(
				() => pushesOn(clock.id),
				(count) => count >= 1,
			);
			expect(await pushesOn(clock.id)).toBe(1);
		}, 120_000);

		it("accepts the winning phone and refuses a competing phone during subscription creation", async () => {
			const { clock, customer, session } = await openSession({
				mode: "SUBSCRIPTION",
			});
			const holder = await app.database.pool.connect();
			const waitForBlockedPayments = (count: number) =>
				app.waitFor(
					async () => {
						const { rows } = await app.database.pool.query(
							`select count(*)::int as blocked from pg_stat_activity
							  where wait_event_type = 'Lock' and datname = current_database()
							  and query ilike 'update%customers%'`,
						);
						return rows[0].blocked;
					},
					(blocked) => blocked === count,
				);
			const submit = (phone_number: string) =>
				pay(session.public_token, { phone_number });
			try {
				await holder.query("begin");
				await holder.query(
					"select id from customers where id = $1 for update",
					[stripPrefix(customer.id)],
				);
				const winner = submit(NO_RESPONSE_PHONE);
				await waitForBlockedPayments(1);
				const same = submit(`0${NO_RESPONSE_PHONE.slice(3)}`);
				const other = submit(SUCCESS_PHONE);
				await waitForBlockedPayments(3);
				await holder.query("commit");

				expect((await winner).status).toBe(202);
				expect((await same).status).toBe(202);
				expect(await other).toMatchObject({
					status: 409,
					json: {
						error: {
							code: "PAYMENT_IN_PROGRESS",
							context: { phone: "07••••0003" },
						},
					},
				});
				await app.waitFor(
					() => pushesOn(clock.id),
					(count) => count >= 1,
				);
				expect(await pushesOn(clock.id)).toBe(1);
			} finally {
				holder.release(true);
			}
		}, 120_000);

		it("answers pending for the same phone while a payment is processing, refuses a second phone, and refuses to expire the session", async () => {
			const { clock, session } = await openSession();

			expect(
				(await pay(session.public_token, { phone_number: NO_RESPONSE_PHONE }))
					.status,
			).toBe(202);
			const [intent] = await intentsFor(session.id);
			expect(intent?.status).toBe(PaymentIntentStatus.PROCESSING);
			await app.waitFor(
				() => pushesOn(clock.id),
				(count) => count === 1,
			);

			const repeat = await pay(session.public_token, {
				phone_number: `0${NO_RESPONSE_PHONE.slice(3)}`,
			});
			expect(repeat.status, JSON.stringify(repeat.json)).toBe(202);
			expect(repeat.json).toMatchObject({ status: "pending" });

			const otherPhone = await pay<ErrorBody>(session.public_token, {
				phone_number: SUCCESS_PHONE,
			});
			expect(otherPhone.status, JSON.stringify(otherPhone.json)).toBe(409);
			expect(otherPhone.json.error).toMatchObject({
				code: "PAYMENT_IN_PROGRESS",
				message:
					"A payment prompt for this checkout session is already waiting on another phone (07••••0003).",
				context: { phone: "07••••0003" },
			});
			expect(otherPhone.json.error.action).toBeUndefined();
			expect(otherPhone.json.error.agent).toBeUndefined();
			expect(JSON.stringify(otherPhone.json)).not.toContain(
				NO_RESPONSE_PHONE.slice(3),
			);
			expect(await intentsFor(session.id)).toHaveLength(1);
			expect(await pushesOn(clock.id)).toBe(1);

			const expire = await app.request<ErrorBody>(
				"POST",
				`/checkout/sessions/${session.id}/expire`,
				{},
			);
			expect(expire.status, JSON.stringify(expire.json)).toBe(409);
			expect(expire.json.error.code).toBe("PAYMENT_IN_PROGRESS");
		}, 120_000);

		it("refuses sessions that cannot be paid through the public link", async () => {
			const unknown = await app.request<ErrorBody>(
				"POST",
				"/checkout/sessions/public/cs_pub_does_not_exist/pay",
				{ phone_number: SUCCESS_PHONE },
			);
			expect(unknown.status).toBe(404);
			expect(unknown.json.error.code).toBe("CHECKOUT_SESSION_NOT_FOUND");

			const lapsed = await openSession();
			await app.database.pool.query(
				"update checkout_sessions set expires_at = $1 where id = $2",
				[new Date(START.getTime() - 60_000), stripPrefix(lapsed.session.id)],
			);
			const late = await pay<ErrorBody>(lapsed.session.public_token, {
				phone_number: SUCCESS_PHONE,
			});
			expect(late.status, JSON.stringify(late.json)).toBe(410);
			const lapsedAt = new Date(START.getTime() - 60_000);
			expect(late.json.error).toMatchObject({
				code: "CHECKOUT_SESSION_NOT_PAYABLE",
				message: `This checkout session expired at ${lapsedAt.toISOString()}.`,
				context: {
					reason: "expired",
					expired_at: Math.floor(lapsedAt.getTime() / 1000),
				},
			});
			expect(late.json.error.action).toBeUndefined();
			expect(late.json.error.agent).toBeUndefined();

			const expired = await openSession();
			const expire = await app.request(
				"POST",
				`/checkout/sessions/${expired.session.id}/expire`,
				{},
			);
			expect(expire.status, JSON.stringify(expire.json)).toBe(200);
			const closed = await pay<ErrorBody>(expired.session.public_token, {
				phone_number: SUCCESS_PHONE,
			});
			expect(closed.status).toBe(410);
			expect(closed.json.error.code).toBe("CHECKOUT_SESSION_NOT_PAYABLE");
			expect(closed.json.error.context?.reason).toBe("expired");
			expect(closed.json.error.action).toBeUndefined();
			expect(closed.json.error.agent).toBeUndefined();

			const free = await openSession({ unitAmount: 0 });
			const nothingDue = await pay<ErrorBody>(free.session.public_token, {
				phone_number: SUCCESS_PHONE,
			});
			expect(nothingDue.status).toBe(400);
			expect(nothingDue.json.error.code).toBe("CHECKOUT_SESSION_NOT_PAYABLE");
			expect(nothingDue.json.error.context).toEqual({ reason: "nothing_due" });
			expect(nothingDue.json.error.action).toBeUndefined();
			expect(nothingDue.json.error.agent).toBeUndefined();

			expect(
				await intentsFor(lapsed.session.id),
				"no payment intent for a refused session",
			).toHaveLength(0);
		}, 120_000);

		it("rejects a missing or malformed phone number", async () => {
			const { session } = await openSession();

			const missing = await pay<ErrorBody>(session.public_token, {});
			expect(missing.status).toBe(400);
			expect(missing.json.error.code).toBe("PHONE_NUMBER_REQUIRED");

			const malformed = await pay<ErrorBody>(session.public_token, {
				phone_number: "12345",
			});
			expect(malformed.status).toBe(400);
			expect(await intentsFor(session.id)).toHaveLength(0);
		}, 120_000);

		it("lets a clocked session retry past the per-phone prompt limit", async () => {
			const { clock, session } = await openSession();
			const phone = "254711000099";
			const queued = await app.request(
				"POST",
				`/test_clocks/${clock.id}/outcomes`,
				{
					outcomes: [
						{ kind: "payment", network: "mpesa", outcome: "cancelled" },
						{ kind: "payment", network: "mpesa", outcome: "cancelled" },
						{ kind: "payment", network: "mpesa", outcome: "cancelled" },
						{ kind: "payment", network: "mpesa", outcome: "cancelled" },
					],
				},
			);
			expect(queued.status, JSON.stringify(queued.json)).toBe(200);

			const concurrent = await Promise.all(
				[0, 1, 2].map(() => pay(session.public_token, { phone_number: phone })),
			);
			expect(concurrent.map((result) => result.status)).toEqual([
				202, 202, 202,
			]);
			expect(await intentsFor(session.id)).toHaveLength(1);
			let previous: string | null = null;
			for (let attempt = 0; attempt < 3; attempt++) {
				if (attempt > 0) {
					const result = await pay(session.public_token, {
						phone_number: phone,
					});
					expect(result.status, JSON.stringify(result.json)).toBe(202);
				}
				const failed = await app.waitFor(
					async () => ({
						view: await publicSession(session.public_token),
						intentId: (await privateSession(session.id)).payment_intent_id,
					}),
					({ view, intentId }) =>
						intentId !== previous &&
						FAILED_STATUSES.includes(view.payment?.status ?? ""),
				);
				previous = failed.intentId;
			}

			const fourth = await pay(session.public_token, { phone_number: phone });
			expect(fourth.status, JSON.stringify(fourth.json)).toBe(202);
			expect(await intentsFor(session.id)).toHaveLength(4);
		}, 180_000);

		it("allows applying a promotion code and retrying payment after a cancelled attempt", async () => {
			const { session } = await openSession({
				quantity: 1,
				allowPromotionCodes: true,
			});
			const promoCode = `RETRY20${seq}`;
			await created("/discounts", {
				code: promoCode,
				type: "FIXED_AMOUNT",
				amount_off: 10_000,
				currency: "KES",
				minimum_amount: 0,
				maximum_discount_amount: 0,
				applies_to_all_products: true,
				applies_to_all_prices: true,
			});

			const first = await pay(session.public_token, {
				phone_number: CANCEL_PHONE,
			});
			expect(first.status, JSON.stringify(first.json)).toBe(202);
			const failed = await waitForFailedPayment(session.public_token);
			expect(failed.payment?.failure_code).toBe("transaction_cancelled");

			const applied = await app.request<PublicSession>(
				"POST",
				`/checkout/sessions/public/${session.public_token}/discount`,
				{ code: promoCode },
			);
			expect(applied.status, JSON.stringify(applied.json)).toBe(200);
			expect(applied.json.amount_total).toBe(40_000);

			const second = await pay(session.public_token, {
				phone_number: SUCCESS_PHONE,
			});
			expect(second.status, JSON.stringify(second.json)).toBe(202);
			const completed = await app.waitFor(
				() => publicSession(session.public_token),
				(row) => row.status === CheckoutSessionStatus.COMPLETE,
			);
			expect(completed).toEqual({
				object: "checkout_session",
				status: CheckoutSessionStatus.COMPLETE,
			});
			const settledSession = await privateSession(session.id);
			expect(settledSession.payment_intent_id).toEqual(expect.any(String));
			const settledIntent = (
				await app.request<PaymentIntent>(
					"GET",
					`/payment_intents/${settledSession.payment_intent_id}`,
				)
			).json;
			expect(settledIntent.amount).toBe(40_000);
		}, 120_000);

		it("retries a SUBSCRIPTION checkout session on the same invoice intent after a cancelled attempt", async () => {
			const { session } = await openSession({
				mode: "SUBSCRIPTION",
				quantity: 1,
			});

			const first = await pay(session.public_token, {
				phone_number: CANCEL_PHONE,
			});
			expect(first.status, JSON.stringify(first.json)).toBe(202);
			const failed = await waitForFailedPayment(session.public_token);
			expect(failed.payment?.failure_code).toBe("transaction_cancelled");

			const firstIntentId = (await privateSession(session.id))
				.payment_intent_id;
			if (!firstIntentId) {
				throw new Error("expected subscription checkout payment intent");
			}

			const second = await pay(session.public_token, {
				phone_number: SUCCESS_PHONE,
			});
			expect(second.status, JSON.stringify(second.json)).toBe(202);
			const completed = await app.waitFor(
				() =>
					app.request<Session & { subscription_id: string | null }>(
						"GET",
						`/checkout/sessions/${session.id}`,
					),
				(result) => result.json.status === CheckoutSessionStatus.COMPLETE,
			);
			expect(completed.json.payment_intent_id).toBe(firstIntentId);
			expect(
				(await intentsFor(session.id)).filter(
					(row) => row.status !== PaymentIntentStatus.CANCELED,
				),
			).toEqual([
				{
					id: stripPrefix(firstIntentId),
					status: PaymentIntentStatus.SUCCEEDED,
				},
			]);
			const { rows: attemptRows } = await app.database.pool.query<{
				status: string;
			}>(
				"select status from payment_attempts where payment_intent_id = $1 order by created_at, id",
				[stripPrefix(firstIntentId)],
			);
			expect(attemptRows.map((row) => row.status)).toEqual([
				"FAILED",
				"SUCCEEDED",
			]);
			const subscription = await app.request<{ status: string }>(
				"GET",
				`/subscriptions/${completed.json.subscription_id}`,
			);
			expect(subscription.json.status).toBe("ACTIVE");
		}, 120_000);
	},
);
