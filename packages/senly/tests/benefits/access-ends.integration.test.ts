import {
	BenefitGrantStatus,
	CheckoutSessionStatus,
	CollectionMethod,
	Currency,
	PaymentIntentStatus,
	Price,
	Product,
	SubscriptionStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { grantBenefitManually } from "@/core/benefits/grant-service";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import type { TestClockOutcomeName } from "@/core/test-clocks/outcomes";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import {
	createTestClockApp,
	testClockUnavailable,
	type CustomerResponse,
	type JsonObject,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const PRO = 150_000;
const BASIC = 100_000;
const PASS = 10_000;
const JAN_1 = new Date("2030-01-01T00:00:00Z");
const JAN_10 = new Date("2030-01-10T00:00:00Z");
const FEB_1 = new Date("2030-02-01T00:00:00Z");
const PRO_SLUGS = ["pro-access", "pro-flag", "pro-key", "pro-limit"];

type Subscription = { id: string; status: string; current_period_end: number };
type StateGrant = {
	id: string;
	source: { kind: string; status?: string; cancel_at_period_end?: boolean };
};
type State = {
	benefits: { slug: string; type: string; grants: StateGrant[] }[];
	limits: { key: string; used: number }[];
};
type Validation = {
	valid: boolean;
	code?: string;
	license_key: { id: string; status: string; usage: number } | null;
};
type LicenseKey = { id: string; key: string; status: string; usage: number };
type Resource = { id: string };

const unix = (at: Date) => Math.floor(at.getTime() / 1000);

describe.skipIf(skip !== null)(
	"access ends when a grant expires or a purchase is revoked (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;
		let pro: Resource;
		let basic: Resource;
		let pass: Resource;
		const benefits: Record<string, Resource> = {};
		let phoneSeq = 0;

		const created = async <T>(path: string, body: JsonObject): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect([200, 201], `${path}: ${JSON.stringify(result.json)}`).toContain(
				result.status,
			);
			return result.json;
		};

		const seedBenefit = async (
			slug: string,
			type: string,
			properties: JsonObject,
		) => {
			benefits[slug] = await created<Resource>("/benefits", {
				type,
				name: slug,
				slug,
				properties,
			});
		};

		const attach = (productId: string, slug: string) =>
			created(`/products/${productId}/benefits`, {
				benefit_id: benefits[slug]!.id,
			});

		const recurring = async (name: string, unitAmount: number) => {
			const product = await created<Resource>("/products", {
				name,
				type: Product.SERVICE,
			});
			const price = await created<Resource>("/prices", {
				product_id: product.id,
				unit_amount: unitAmount,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: "MONTH",
				billing_interval_count: 1,
			});
			return { product, price };
		};

		beforeAll(async () => {
			stubDarajaCollectEnv();
			vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "credential");
			app = await createTestClockApp();
			await seedBenefit("pro-access", "CUSTOM", {});
			await seedBenefit("pro-flag", "FEATURE_FLAG", { flag: "pro" });
			await seedBenefit("pro-key", "LICENSE_KEYS", { prefix: "PRO" });
			await seedBenefit("pro-limit", "LIMIT", { key: "seats", limit: 5 });
			await seedBenefit("basic-access", "CUSTOM", {});
			await seedBenefit("pass-key", "LICENSE_KEYS", { prefix: "PASS" });

			const proPlan = await recurring("Pro", PRO);
			pro = proPlan.price;
			for (const slug of PRO_SLUGS) await attach(proPlan.product.id, slug);
			const basicPlan = await recurring("Basic", BASIC);
			basic = basicPlan.price;
			await attach(basicPlan.product.id, "basic-access");

			const passProduct = await created<Resource>("/products", {
				name: "Lifetime pass",
				type: Product.SERVICE,
			});
			pass = await created<Resource>("/prices", {
				product_id: passProduct.id,
				unit_amount: PASS,
				currency: Currency.KES,
				type: "ONE_TIME",
			});
			await attach(passProduct.id, "pass-key");
		}, 180_000);

		afterAll(async () => {
			vi.unstubAllEnvs();
			await app?.teardown();
		}, 120_000);

		const nextPhone = () => {
			phoneSeq += 1;
			return `2547200000${String(phoneSeq).padStart(2, "0")}`;
		};

		const stateOf = async (customerId: string) => {
			const result = await app.request<State>(
				"GET",
				`/customers/${customerId}/state`,
			);
			expect(result.status, JSON.stringify(result.json)).toBe(200);
			return result.json;
		};

		const slugsIn = (state: State) =>
			state.benefits.map((entry) => entry.slug).toSorted();

		const validate = async (key: string, incrementUsage = 0) => {
			const result = await app.request<Validation>(
				"POST",
				"/license_keys/validate",
				{ key, increment_usage: incrementUsage },
			);
			expect(result.status, JSON.stringify(result.json)).toBe(200);
			return result.json;
		};

		const keysOf = async (customerId: string) =>
			(
				await app.request<{ data: LicenseKey[] }>(
					"GET",
					`/license_keys?customer_id=${customerId}&limit=100`,
				)
			).json.data;

		const soleKey = async (customerId: string) => {
			const keys = await keysOf(customerId);
			expect(keys).toHaveLength(1);
			return keys[0]!;
		};

		const grantStatuses = async (subscriptionId: string) =>
			(
				await app.database.pool.query<{ status: string }>(
					"select status from benefit_grants where subscription_id = $1 order by id",
					[stripPrefix(subscriptionId)],
				)
			).rows.map((row) => row.status);

		const getSubscription = async (id: string) =>
			(await app.request<Subscription>("GET", `/subscriptions/${id}`)).json;

		const newPayer = async (clockId: string) => {
			const customer = await app.customer(clockId, nextPhone());
			const method = await created<Resource>("/payment_methods", {
				customer_id: customer.id,
				phone_number: customer.phone_number,
				provider: "DARAJA",
			});
			return { customer, methodId: method.id };
		};

		const subscribeAndPay = async (
			customer: CustomerResponse,
			methodId: string,
			priceId: string,
		) => {
			const subscription = await created<Subscription>("/subscriptions", {
				customer_id: customer.id,
				payment_method_id: methodId,
				items: [{ price_id: priceId, quantity: 1 }],
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
			});
			expect(subscription.status).toBe(SubscriptionStatus.INCOMPLETE);
			const { rows } = await app.database.pool.query<{ id: string }>(
				"select id from payment_intents where subscription_id = $1",
				[stripPrefix(subscription.id)],
			);
			expect(rows).toHaveLength(1);
			await created(
				`/payment_intents/${addPrefix("payment_intents", rows[0]!.id)}/confirm`,
				{},
			);
			await app.waitFor(
				() => getSubscription(subscription.id),
				(row) => row.status === SubscriptionStatus.ACTIVE,
			);
			return subscription;
		};

		const proSubscriber = async (name: string) => {
			const clock = await app.clock(name, JAN_1);
			const { customer, methodId } = await newPayer(clock.id);
			const subscription = await subscribeAndPay(customer, methodId, pro.id);
			await app.waitFor(
				() => grantStatuses(subscription.id),
				(statuses) =>
					statuses.length === PRO_SLUGS.length &&
					statuses.every((status) => status === BenefitGrantStatus.GRANTED),
			);
			return { clock, customer, methodId, subscription };
		};

		const queueFailures = (clockId: string, count: number) =>
			app.context.internalAdapter.pushTestClockOutcomes(
				clockId,
				Array.from({ length: count }, () => ({
					kind: "payment" as const,
					network: "mpesa",
					outcome: "insufficient_funds" satisfies TestClockOutcomeName,
				})),
			);

		const renewalInvoiceId = async (subscriptionId: string, at: Date) => {
			const { rows } = await app.database.pool.query<{ id: string }>(
				"select id from invoices where subscription_id = $1 and period_start = $2",
				[stripPrefix(subscriptionId), at],
			);
			expect(rows).toHaveLength(1);
			return addPrefix("invoices", rows[0]!.id);
		};

		const buyPass = async (customer: CustomerResponse) => {
			const session = await created<{
				id: string;
				public_token: string;
				payment_intent_id: string | null;
			}>("/checkout/sessions", {
				mode: "PAYMENT",
				customer_id: customer.id,
				success_url: "/thanks",
				cancel_url: "/cancel",
				line_items: [{ price_id: pass.id, quantity: 1 }],
				checkout: { base_url: "https://shop.example.co.ke" },
			});
			const paid = await app.request(
				"POST",
				`/checkout/sessions/public/${session.public_token}/pay`,
				{ phone_number: `0${customer.phone_number?.slice(-9)}` },
			);
			expect(paid.status, JSON.stringify(paid.json)).toBe(202);
			const completed = await app.waitFor(
				async () =>
					(
						await app.request<{
							status: string;
							payment_intent_id: string | null;
						}>("GET", `/checkout/sessions/${session.id}`)
					).json,
				(row) => row.status === CheckoutSessionStatus.COMPLETE,
			);
			const intentId = completed.payment_intent_id;
			if (!intentId) throw new Error("the completed session has no payment");
			await app.waitFor(
				() =>
					app.context.internalAdapter.findBenefitGrantsByPaymentIntent(
						stripPrefix(intentId),
					),
				(rows) => rows.some((row) => row.status === BenefitGrantStatus.GRANTED),
			);
			return intentId;
		};

		const newCustomerWithoutClock = async () => {
			const phone = nextPhone();
			return created<CustomerResponse>("/customers", {
				email: `access-${phone}-${crypto.randomUUID().slice(0, 8)}@example.com`,
				first_name: "Wanjiku",
				phone_number: `+${phone}`,
			});
		};

		it("a manual grant that expired 1 minute ago is missing from customer state before any job runs", async () => {
			const customer = await newCustomerWithoutClock();
			const grant = await created<Resource>("/benefit_grants", {
				benefit_id: benefits["basic-access"]!.id,
				customer_id: customer.id,
				expires_at: unix(new Date(Date.now() + 60 * 60_000)),
			});
			expect(slugsIn(await stateOf(customer.id))).toEqual(["basic-access"]);

			await app.database.pool.query(
				"update benefit_grants set expires_at = now() - interval '1 minute' where id = $1",
				[stripPrefix(grant.id)],
			);
			const stored = await app.database.pool.query<{ status: string }>(
				"select status from benefit_grants where id = $1",
				[stripPrefix(grant.id)],
			);
			expect(stored.rows[0]?.status).toBe(BenefitGrantStatus.GRANTED);

			const state = await stateOf(customer.id);

			expect(slugsIn(state)).toEqual([]);
		}, 120_000);

		it("a license key fails validation as soon as a full refund is saved", async () => {
			const clock = await app.clock("refund revokes key", JAN_1);
			const customer = await app.customer(clock.id, nextPhone());
			const intentId = await buyPass(customer);
			const key = await soleKey(customer.id);
			expect(await validate(key.key)).toMatchObject({
				valid: true,
				code: "VALID",
			});

			const refund = await created<Resource>("/refunds", {
				payment_intent_id: intentId,
			});
			await created(`/refunds/${refund.id}/process`, {});
			await app.waitFor(
				async () =>
					(
						await app.request<{ status: string }>(
							"GET",
							`/refunds/${refund.id}`,
						)
					).json.status,
				(status) => status === "SUCCEEDED",
			);

			expect(await validate(key.key)).toMatchObject({
				valid: false,
				code: "LICENSE_KEY_REVOKED",
			});
			expect(slugsIn(await stateOf(customer.id))).toEqual([]);
			expect(
				(
					await app.context.internalAdapter.findBenefitGrantsByPaymentIntent(
						stripPrefix(intentId),
					)
				).map((grant) => grant.status),
			).toEqual([BenefitGrantStatus.REVOKED]);
		}, 180_000);

		it("a license key fails validation as soon as a cancel at once is saved", async () => {
			const { customer, subscription } = await proSubscriber("cancel at once");
			const key = await soleKey(customer.id);
			expect(await validate(key.key)).toMatchObject({ valid: true });

			const canceled = await app.request(
				"POST",
				`/subscriptions/${subscription.id}/cancel`,
				{ cancel_at_period_end: false, prorate: false },
			);
			expect(canceled.status, JSON.stringify(canceled.json)).toBe(200);

			expect(await validate(key.key)).toMatchObject({
				valid: false,
				code: "LICENSE_KEY_REVOKED",
			});
			expect(slugsIn(await stateOf(customer.id))).toEqual([]);
		}, 180_000);

		it("after a portal cancel on 10 Jan the Pro grants and the key hold until 1 Feb, then the grants are REVOKED and the key answers LICENSE_KEY_REVOKED", async () => {
			const { clock, customer, subscription } =
				await proSubscriber("portal cancel");
			const key = await soleKey(customer.id);
			await app.advance(clock.id, JAN_10);
			const session = await created<{ token: string }>(
				"/customer_portal/sessions",
				{ customer_id: customer.id },
			);
			const canceled = await app.request(
				"POST",
				`/customer_portal/${session.token}/subscriptions/${subscription.id}/cancel`,
				{},
			);
			expect(canceled.status, JSON.stringify(canceled.json)).toBe(200);

			const midPeriod = await stateOf(customer.id);
			expect(slugsIn(midPeriod)).toEqual(PRO_SLUGS);
			for (const entry of midPeriod.benefits) {
				expect(entry.grants).toHaveLength(1);
				expect(entry.grants[0]?.source).toMatchObject({
					kind: "subscription",
					status: SubscriptionStatus.ACTIVE,
					cancel_at_period_end: true,
				});
			}
			expect(await validate(key.key)).toMatchObject({ valid: true });

			await app.advance(clock.id, new Date("2030-01-31T23:59:00Z"));
			expect(slugsIn(await stateOf(customer.id))).toEqual(PRO_SLUGS);
			expect(await validate(key.key)).toMatchObject({ valid: true });
			expect(await grantStatuses(subscription.id)).toEqual(
				PRO_SLUGS.map(() => BenefitGrantStatus.GRANTED),
			);

			await app.advance(clock.id, new Date("2030-02-01T00:01:00Z"));
			await app.waitFor(
				() => grantStatuses(subscription.id),
				(statuses) =>
					statuses.length === PRO_SLUGS.length &&
					statuses.every((status) => status === BenefitGrantStatus.REVOKED),
			);

			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.CANCELED,
			);
			expect(await validate(key.key)).toMatchObject({
				valid: false,
				code: "LICENSE_KEY_REVOKED",
			});
			expect(slugsIn(await stateOf(customer.id))).toEqual([]);
		}, 300_000);

		it("a subscription that goes UNPAID and is then paid gets the same license key back with its usage count unchanged", async () => {
			const { clock, customer, methodId, subscription } =
				await proSubscriber("unpaid then paid");
			const before = await soleKey(customer.id);
			expect(await validate(before.key, 3)).toMatchObject({
				valid: true,
				license_key: { usage: 3 },
			});

			await queueFailures(clock.id, 4);
			await app.advance(clock.id, new Date("2030-02-17T00:00:30Z"));
			await app.waitFor(
				() => getSubscription(subscription.id),
				(row) => row.status === SubscriptionStatus.UNPAID,
			);
			await app.waitFor(
				() => grantStatuses(subscription.id),
				(statuses) =>
					statuses.every((status) => status === BenefitGrantStatus.REVOKED),
			);
			expect(await validate(before.key)).toMatchObject({
				valid: false,
				code: "LICENSE_KEY_REVOKED",
			});

			const overdue = await renewalInvoiceId(subscription.id, FEB_1);
			const paid = await app.request("POST", `/invoices/${overdue}/pay`, {
				payment_method_id: methodId,
			});
			expect(paid.status, JSON.stringify(paid.json)).toBe(200);
			await app.waitFor(
				async () =>
					(
						await app.database.pool.query<{ status: string }>(
							"select status from payment_intents where invoice_id = $1 order by created_at desc",
							[stripPrefix(overdue)],
						)
					).rows[0]?.status,
				(status) => status === PaymentIntentStatus.PROCESSING,
			);
			await app.advance(clock.id, new Date("2030-02-17T00:05:00Z"));
			await app.waitFor(
				() => getSubscription(subscription.id),
				(row) => row.status === SubscriptionStatus.ACTIVE,
			);
			await app.waitFor(
				() => grantStatuses(subscription.id),
				(statuses) =>
					statuses.length === PRO_SLUGS.length &&
					statuses.every((status) => status === BenefitGrantStatus.GRANTED),
			);

			const after = await soleKey(customer.id);
			expect(after).toMatchObject({
				id: before.id,
				key: before.key,
				status: "GRANTED",
				usage: 3,
			});
			expect(await validate(before.key)).toMatchObject({
				valid: true,
				license_key: { id: before.id, usage: 3 },
			});
		}, 300_000);

		it("a change from Pro to Basic scheduled for period end keeps the Pro benefits until 1 Feb", async () => {
			const { clock, customer, subscription } = await proSubscriber(
				"downgrade at period end",
			);
			const key = await soleKey(customer.id);
			await app.advance(clock.id, JAN_10);
			const scheduled = await app.request<{ schedule: unknown }>(
				"PUT",
				`/subscriptions/${subscription.id}`,
				{
					items: [{ price_id: basic.id, quantity: 1 }],
					apply_at: "period_end",
				},
			);
			expect(scheduled.status, JSON.stringify(scheduled.json)).toBe(200);
			expect(scheduled.json.schedule).not.toBeNull();

			expect(slugsIn(await stateOf(customer.id))).toEqual(PRO_SLUGS);
			await app.advance(clock.id, new Date("2030-01-31T23:59:00Z"));
			expect(slugsIn(await stateOf(customer.id))).toEqual(PRO_SLUGS);
			expect(await validate(key.key)).toMatchObject({ valid: true });
			expect(await grantStatuses(subscription.id)).toEqual(
				PRO_SLUGS.map(() => BenefitGrantStatus.GRANTED),
			);

			await app.advance(clock.id, new Date("2030-02-01T00:01:00Z"));
			await app.waitFor(
				async () => slugsIn(await stateOf(customer.id)),
				(slugs) => slugs.length === 1 && slugs[0] === "basic-access",
			);
			expect(await validate(key.key)).toMatchObject({
				valid: false,
				code: "LICENSE_KEY_REVOKED",
			});
		}, 300_000);

		it("a change from Pro to Basic applied at once revokes the Pro grants and the Pro license key in the same request, and customer state lists only the Basic benefits", async () => {
			const { customer, subscription } = await proSubscriber("downgrade now");
			const key = await soleKey(customer.id);
			expect(await validate(key.key)).toMatchObject({ valid: true });

			const changed = await app.request(
				"PUT",
				`/subscriptions/${subscription.id}`,
				{
					items: [{ price_id: basic.id, quantity: 1 }],
					proration_behavior: "CREATE_PRORATIONS",
				},
			);
			expect(changed.status, JSON.stringify(changed.json)).toBe(200);

			const grants = await app.database.pool.query<{
				slug: string;
				status: string;
			}>(
				`select b.slug, g.status from benefit_grants g
				   join benefits b on b.id = g.benefit_id
				  where g.subscription_id = $1 order by b.slug`,
				[stripPrefix(subscription.id)],
			);
			expect(
				grants.rows
					.filter((row) => PRO_SLUGS.includes(row.slug))
					.map((row) => row.status),
			).toEqual(PRO_SLUGS.map(() => BenefitGrantStatus.REVOKED));
			expect(await validate(key.key)).toMatchObject({
				valid: false,
				code: "LICENSE_KEY_REVOKED",
			});
			expect(slugsIn(await stateOf(customer.id))).toEqual(["basic-access"]);
		}, 300_000);

		const addUsage = (
			customerId: string,
			body: { key: string; add: number; idempotency_key: string },
		) =>
			app.request<{ used: number; code?: string; error?: { code: string } }>(
				"POST",
				`/customers/${customerId}/limit_usage`,
				body,
			);

		const usedFor = async (customerId: string, key: string) =>
			(
				await app.context.internalAdapter.findLimitUsageByCustomer(customerId)
			).find((entry) => entry.key === key)?.used ?? 0;

		it("20 calls at the same time that each add 1 with different keys give a count of 20", async () => {
			const customer = await newCustomerWithoutClock();

			const responses = await Promise.all(
				Array.from({ length: 20 }, (_, index) =>
					addUsage(customer.id, {
						key: "api_calls",
						add: 1,
						idempotency_key: `call-${index}`,
					}),
				),
			);

			expect(responses.map((response) => response.status)).toEqual(
				Array.from({ length: 20 }, () => 200),
			);
			expect(
				responses
					.map((response) => response.json.used)
					.toSorted((a, b) => a - b),
			).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
			expect(await usedFor(customer.id, "api_calls")).toBe(20);
		}, 120_000);

		it("the same key sent twice counts once", async () => {
			const customer = await newCustomerWithoutClock();
			const body = { key: "api_calls", add: 1, idempotency_key: "once" };

			const sequential = [
				await addUsage(customer.id, body),
				await addUsage(customer.id, body),
			];
			const concurrent = await Promise.all([
				addUsage(customer.id, { ...body, idempotency_key: "once-concurrent" }),
				addUsage(customer.id, { ...body, idempotency_key: "once-concurrent" }),
			]);

			expect(sequential.map((response) => response.status)).toEqual([200, 200]);
			expect(concurrent.map((response) => response.status)).toEqual([200, 200]);
			expect(await usedFor(customer.id, "api_calls")).toBe(2);
		}, 120_000);

		it("the same key with a different amount returns 422", async () => {
			const customer = await newCustomerWithoutClock();
			const first = await addUsage(customer.id, {
				key: "api_calls",
				add: 1,
				idempotency_key: "amount",
			});
			expect(first.status).toBe(200);

			const second = await addUsage(customer.id, {
				key: "api_calls",
				add: 2,
				idempotency_key: "amount",
			});

			expect(second.status).toBe(422);
			expect(second.json.error?.code).toBe("IDEMPOTENCY_KEY_REUSE");
			expect(await usedFor(customer.id, "api_calls")).toBe(1);
		}, 120_000);

		it("with a limit of 20 and a count of 19, 5 calls at the same time that each add 1 give one success and a count of 20, and the other 4 get a 4xx limit error", async () => {
			const customer = await newCustomerWithoutClock();
			const benefit = await created<Resource>("/benefits", {
				type: "LIMIT",
				name: "quota-20",
				slug: `quota-20-${crypto.randomUUID().slice(0, 8)}`,
				properties: { key: "quota", limit: 20 },
			});
			await created("/benefit_grants", {
				benefit_id: benefit.id,
				customer_id: customer.id,
			});
			const seeded = await addUsage(customer.id, {
				key: "quota",
				add: 19,
				idempotency_key: "seed",
			});
			expect(seeded.status).toBe(200);

			const responses = await Promise.all(
				Array.from({ length: 5 }, (_, index) =>
					addUsage(customer.id, {
						key: "quota",
						add: 1,
						idempotency_key: `race-${index}`,
					}),
				),
			);

			expect(
				responses.filter((response) => response.status === 200),
			).toHaveLength(1);
			const refused = responses.filter((response) => response.status !== 200);
			expect(refused).toHaveLength(4);
			for (const response of refused) {
				expect(response.status).toBeGreaterThanOrEqual(400);
				expect(response.status).toBeLessThan(500);
			}
			expect(await usedFor(customer.id, "quota")).toBe(20);
		}, 120_000);

		it("a customer with 150 live grants sees all 150 in customer state", async () => {
			const customer = await newCustomerWithoutClock();
			const benefitIds: string[] = [];
			for (let index = 0; index < 150; index++) {
				const benefit = await app.context.internalAdapter.createBenefit({
					type: "CUSTOM",
					name: `Bulk ${index}`,
					slug: `bulk-${crypto.randomUUID().slice(0, 12)}`,
					properties: {},
				});
				benefitIds.push(benefit.id);
			}
			for (const benefitId of benefitIds) {
				await grantBenefitManually(app.context, {
					benefitId,
					customerId: customer.id,
					expiresAt: null,
				});
			}
			const live = await app.database.pool.query(
				"select id from benefit_grants where customer_id = $1 and status = 'GRANTED'",
				[stripPrefix(customer.id)],
			);
			expect(live.rows).toHaveLength(150);

			const state = await stateOf(customer.id);

			const listed = state.benefits.flatMap((entry) => entry.grants);
			expect(listed).toHaveLength(150);
			expect(new Set(listed.map((grant) => grant.id)).size).toBe(150);
		}, 300_000);
	},
);
