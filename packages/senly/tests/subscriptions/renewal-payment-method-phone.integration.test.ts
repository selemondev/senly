import {
	CollectionMethod,
	Currency,
	InvoiceStatus,
	Price,
	Product,
	SubscriptionStatus,
} from "@senly/shared";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

import { addPrefix, stripPrefix } from "@/core/db/utils";
import * as simulatorFetch from "@/core/providers/daraja/simulator/fetch";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { $fetch } from "@/core/utils/fetch";
import {
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const PRO = 150_000;
const START = new Date("2030-01-01T00:00:00Z");
let RECORD_PHONE = "";
let METHOD_PHONE = "";
let CHANGED_PHONE = "";
const STK_PUSH_PATH = "/mpesa/stkpush/v1/processrequest";
const SECOND_MS = 1_000;

type Subscription = { id: string; status: string };
type Push = { phone: string; shillings: number };
type InvoiceRow = {
	id: string;
	status: string;
	total: number;
	amount_paid: number;
	period_start: Date;
	next_payment_attempt: Date | null;
	attempt_count: number;
};

const digits = (phone: string) => phone.replace("+", "");

describe.skipIf(skip !== null)(
	"renewals and retries prompt the subscription's own phone (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;
		let planSeq = 0;
		let emailSeq = 0;
		let testSeq = 0;
		const pushes: Push[] = [];
		let refusedPhone: string | null = null;

		beforeAll(async () => {
			app = await createTestClockApp();
			const original = simulatorFetch.createSimulatorFetch;
			vi.spyOn(simulatorFetch, "createSimulatorFetch").mockImplementation(
				(deps) => {
					const inner = original(deps);
					const recording = async (path: string, init?: { body?: string }) => {
						if (path === STK_PUSH_PATH) {
							const payload = JSON.parse(init?.body ?? "{}");
							pushes.push({
								phone: String(payload.PhoneNumber),
								shillings: Number(payload.Amount),
							});
							if (String(payload.PhoneNumber) === refusedPhone) {
								return {
									data: null,
									error: {
										status: 400,
										statusText: "Bad Request",
										errorCode: "400.008.01",
										errorMessage: "Invalid credentials",
									},
								};
							}
						}
						return inner(path, init);
					};
					return recording as unknown as typeof $fetch;
				},
			);
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		beforeEach(() => {
			testSeq += 1;
			const stem = `+2547${String(testSeq).padStart(2, "0")}100`;
			RECORD_PHONE = `${stem}001`;
			METHOD_PHONE = `${stem}002`;
			CHANGED_PHONE = `${stem}003`;
		});

		afterEach(() => {
			pushes.length = 0;
			refusedPhone = null;
		});

		const seedPro = async () => {
			planSeq += 1;
			const internalAdapter = app.context.internalAdapter;
			const product = await internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Pro ${planSeq}`,
					type: Product.SERVICE,
				}),
			);
			const price = await internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: PRO,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			return price.id;
		};

		const queueOutcomes = async (clockId: string, outcomes: string[]) => {
			const queued = await app.request(
				"POST",
				`/test_clocks/${clockId}/outcomes`,
				{
					outcomes: outcomes.map((outcome) => ({
						kind: "payment",
						network: "mpesa",
						outcome,
					})),
				},
			);
			expect(queued.status, JSON.stringify(queued.json)).toBe(200);
		};

		const getSubscription = async (id: string) =>
			(await app.request<Subscription>("GET", `/subscriptions/${id}`)).json;

		const createCustomer = async (clockId: string, phone: string | null) => {
			if (phone) return app.customer(clockId, phone);
			emailSeq += 1;
			const created = await app.request<{ id: string }>("POST", "/customers", {
				email: `no-phone-${emailSeq}-${crypto.randomUUID().slice(0, 8)}@example.com`,
				first_name: "Wanjiku",
				test_clock_id: clockId,
			});
			expect(created.status, JSON.stringify(created.json)).toBe(201);
			return created.json;
		};

		const createMethod = async (customerId: string, phone: string) => {
			const method = await app.request<{ id: string }>(
				"POST",
				"/payment_methods",
				{
					customer_id: customerId,
					phone_number: phone,
					provider: "DARAJA",
				},
			);
			expect(method.status, JSON.stringify(method.json)).toBeLessThan(300);
			return method.json.id;
		};

		const subscribe = async (
			clockId: string,
			phones: { record: string | null; method: string },
		) => {
			const customer = await createCustomer(clockId, phones.record);
			const methodId = await createMethod(customer.id, phones.method);
			const priceId = await seedPro();
			const created = await app.request<Subscription>(
				"POST",
				"/subscriptions",
				{
					customer_id: customer.id,
					payment_method_id: methodId,
					items: [{ price_id: priceId, quantity: 1 }],
					collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
				},
			);
			expect(created.status, JSON.stringify(created.json)).toBeLessThan(300);
			return { subscription: created.json, customer, methodId };
		};

		const payFirstInvoice = async (subscriptionId: string) => {
			const { rows } = await app.database.pool.query<{ id: string }>(
				"select id from payment_intents where subscription_id = $1",
				[stripPrefix(subscriptionId)],
			);
			expect(rows).toHaveLength(1);
			const confirmed = await app.request(
				"POST",
				`/payment_intents/${addPrefix("payment_intents", rows[0]!.id)}/confirm`,
				{},
			);
			expect(confirmed.status, JSON.stringify(confirmed.json)).toBe(200);
			await app.waitFor(
				() => getSubscription(subscriptionId),
				(sub) => sub.status === SubscriptionStatus.ACTIVE,
			);
		};

		const invoicesOf = async (subscriptionId: string) =>
			(
				await app.database.pool.query<InvoiceRow>(
					`select id, status, total::int, amount_paid::int, period_start, next_payment_attempt, attempt_count
					   from invoices where subscription_id = $1 order by period_start, created_at`,
					[stripPrefix(subscriptionId)],
				)
			).rows;

		const renewalInvoice = async (subscriptionId: string) => {
			const invoice = (await invoicesOf(subscriptionId)).find(
				(row) =>
					row.period_start.getTime() ===
					new Date("2030-02-01T00:00:00Z").getTime(),
			);
			if (!invoice) throw new Error("The renewal has no invoice");
			return invoice;
		};

		const dunningState = async (subscriptionId: string) => {
			const invoice = await renewalInvoice(subscriptionId);
			const { rows } = await app.database.pool.query<{ failed: number }>(
				`select count(*)::int as failed
				   from payment_attempts pa
				   join payment_intents pi on pi.id = pa.payment_intent_id
				  where pi.invoice_id = $1 and pa.status = 'FAILED'`,
				[invoice.id],
			);
			return {
				attempt_count: invoice.attempt_count,
				next_payment_attempt: invoice.next_payment_attempt,
				failedAttempts: rows[0]!.failed,
			};
		};

		it("prompts the payment method phone for the first KES 1,500 invoice", async () => {
			const clock = await app.clock("first invoice phone", START);
			const { subscription } = await subscribe(clock.id, {
				record: RECORD_PHONE,
				method: METHOD_PHONE,
			});

			await payFirstInvoice(subscription.id);

			expect(pushes).toEqual([
				{ phone: digits(METHOD_PHONE), shillings: PRO / 100 },
			]);
		}, 180_000);

		it("prompts the payment method phone for the 1 Feb renewal", async () => {
			const clock = await app.clock("renewal phone", START);
			const { subscription } = await subscribe(clock.id, {
				record: RECORD_PHONE,
				method: METHOD_PHONE,
			});
			await payFirstInvoice(subscription.id);
			pushes.length = 0;

			await app.advance(clock.id, new Date("2030-02-01T00:00:01Z"));

			await app.waitFor(
				async () => pushes.length,
				(count) => count >= 1,
			);
			expect(pushes).toEqual([
				{ phone: digits(METHOD_PHONE), shillings: PRO / 100 },
			]);
		}, 180_000);

		it("prompts the payment method phone for the 2 Feb retry after a failed renewal", async () => {
			const clock = await app.clock("retry phone", START);
			const { subscription } = await subscribe(clock.id, {
				record: RECORD_PHONE,
				method: METHOD_PHONE,
			});
			await payFirstInvoice(subscription.id);
			pushes.length = 0;
			await queueOutcomes(clock.id, ["insufficient_funds", "success"]);
			await app.advance(clock.id, new Date("2030-02-01T00:00:01Z"));
			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			const failed = await renewalInvoice(subscription.id);
			expect(failed.next_payment_attempt).not.toBeNull();

			await app.advance(
				clock.id,
				new Date(failed.next_payment_attempt!.getTime() + SECOND_MS),
			);

			expect(pushes.map((push) => push.phone)).toEqual([
				digits(METHOD_PHONE),
				digits(METHOD_PHONE),
			]);
		}, 180_000);

		it("charges KES 1,500 at renewal when the customer record has no phone but the payment method has one", async () => {
			const clock = await app.clock("no record phone", START);
			const { subscription } = await subscribe(clock.id, {
				record: null,
				method: METHOD_PHONE,
			});
			await payFirstInvoice(subscription.id);
			pushes.length = 0;

			await app.advance(clock.id, new Date("2030-02-01T00:00:01Z"));

			const february = await app.waitFor(
				() => renewalInvoice(subscription.id),
				(invoice) => invoice.status === InvoiceStatus.PAID,
				10_000,
			);
			expect(february.amount_paid).toBe(PRO);
			expect(pushes).toEqual([
				{ phone: digits(METHOD_PHONE), shillings: PRO / 100 },
			]);
			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.ACTIVE,
			);
		}, 180_000);

		it("sends the 1 Feb prompt to the new phone after the payment method changes on 20 Jan", async () => {
			const clock = await app.clock("changed method phone", START);
			const { subscription, customer } = await subscribe(clock.id, {
				record: RECORD_PHONE,
				method: METHOD_PHONE,
			});
			await payFirstInvoice(subscription.id);
			await app.advance(clock.id, new Date("2030-01-20T00:00:00Z"));
			const changedId = await createMethod(customer.id, CHANGED_PHONE);
			const updated = await app.request<Subscription>(
				"PUT",
				`/subscriptions/${subscription.id}`,
				{ payment_method_id: changedId },
			);
			expect(updated.status, JSON.stringify(updated.json)).toBe(200);
			pushes.length = 0;

			await app.advance(clock.id, new Date("2030-02-01T00:00:01Z"));

			await app.waitFor(
				async () => pushes.length,
				(count) => count >= 1,
			);
			expect(pushes).toEqual([
				{ phone: digits(CHANGED_PHONE), shillings: PRO / 100 },
			]);
		}, 180_000);

		it("renews a subscription with no payment method on the customer's default payment method and refuses to prompt a record phone", async () => {
			const clock = await app.clock("default method renewal", START);
			const priceId = await seedPro();
			const trialOn = async (customerId: string) => {
				const created = await app.request<Subscription>(
					"POST",
					"/subscriptions",
					{
						customer_id: customerId,
						items: [{ price_id: priceId, quantity: 1 }],
						collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
						trial_period_days: 14,
					},
				);
				expect(created.status, JSON.stringify(created.json)).toBeLessThan(300);
				return created.json;
			};
			const withDefault = await app.customer(clock.id, RECORD_PHONE);
			const withoutMethodPhone = `${RECORD_PHONE.slice(0, -3)}004`;
			const withoutMethod = await app.customer(clock.id, withoutMethodPhone);
			const renewing = await trialOn(withDefault.id);
			const refused = await trialOn(withoutMethod.id);
			await createMethod(withDefault.id, METHOD_PHONE);
			pushes.length = 0;

			await app.advance(clock.id, new Date("2030-01-15T00:00:01Z"));
			await app.advance(clock.id, new Date("2030-02-15T00:00:01Z"));

			await app.waitFor(
				async () => pushes.length,
				(count) => count >= 2,
				10_000,
			);
			expect(pushes).toEqual([
				{ phone: digits(METHOD_PHONE), shillings: PRO / 100 },
				{ phone: digits(METHOD_PHONE), shillings: PRO / 100 },
			]);
			expect((await getSubscription(renewing.id)).status).toBe(
				SubscriptionStatus.ACTIVE,
			);
			const { rows } = await app.database.pool.query<{
				status: string;
				last_failure_code: string | null;
			}>(
				"select status, last_failure_code from invoices where subscription_id = $1 order by period_start",
				[stripPrefix(refused.id)],
			);
			expect(rows).toEqual([
				{
					status: InvoiceStatus.UNCOLLECTIBLE,
					last_failure_code: "NO_PAYMENT_METHOD",
				},
				{ status: InvoiceStatus.DRAFT, last_failure_code: null },
			]);
			expect(
				pushes.some((push) => push.phone === digits(withoutMethodPhone)),
			).toBe(false);
		}, 180_000);

		it("prompts the new 003 phone once at once on 3 Feb while PAST_DUE without counting a dunning attempt", async () => {
			const clock = await app.clock("new method during dunning", START);
			const { subscription, customer } = await subscribe(clock.id, {
				record: RECORD_PHONE,
				method: METHOD_PHONE,
			});
			await payFirstInvoice(subscription.id);
			pushes.length = 0;
			await queueOutcomes(clock.id, Array(4).fill("insufficient_funds"));
			await app.advance(clock.id, new Date("2030-02-01T00:00:01Z"));
			const failed = await renewalInvoice(subscription.id);
			await app.advance(
				clock.id,
				new Date(failed.next_payment_attempt!.getTime() + SECOND_MS),
			);
			await app.advance(clock.id, new Date("2030-02-03T00:00:00Z"));
			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			const before = await dunningState(subscription.id);
			const promptsBefore = pushes.length;
			const changedId = await createMethod(customer.id, CHANGED_PHONE);

			const updated = await app.request<Subscription>(
				"PUT",
				`/subscriptions/${subscription.id}`,
				{ payment_method_id: changedId },
			);
			expect(updated.status, JSON.stringify(updated.json)).toBe(200);

			await app.waitFor(
				async () => pushes.length,
				(count) => count > promptsBefore,
				10_000,
			);
			expect(pushes.slice(promptsBefore)).toEqual([
				{ phone: digits(CHANGED_PHONE), shillings: PRO / 100 },
			]);
			await app.waitFor(
				() => dunningState(subscription.id),
				(state) => state.failedAttempts === before.failedAttempts + 1,
			);
			expect(await dunningState(subscription.id)).toMatchObject({
				attempt_count: before.attempt_count,
				next_payment_attempt: before.next_payment_attempt,
			});

			const retryAt = before.next_payment_attempt!.getTime() + SECOND_MS;
			await app.advance(clock.id, new Date(retryAt));
			await app.waitFor(
				async () => pushes.length,
				(count) => count > promptsBefore + 1,
				10_000,
			);
			expect(pushes[promptsBefore + 1]).toEqual({
				phone: digits(CHANGED_PHONE),
				shillings: PRO / 100,
			});
			expect((await dunningState(subscription.id)).attempt_count).toBe(
				before.attempt_count + 1,
			);
		}, 180_000);

		it("keeps the attempt count and the next retry when the new phone's prompt fails to start on 3 Feb while PAST_DUE", async () => {
			const clock = await app.clock("new method fails to start", START);
			const { subscription, customer } = await subscribe(clock.id, {
				record: RECORD_PHONE,
				method: METHOD_PHONE,
			});
			await payFirstInvoice(subscription.id);
			pushes.length = 0;
			await queueOutcomes(clock.id, Array(4).fill("insufficient_funds"));
			await app.advance(clock.id, new Date("2030-02-01T00:00:01Z"));
			await app.advance(clock.id, new Date("2030-02-03T00:00:00Z"));
			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			const before = await dunningState(subscription.id);
			refusedPhone = digits(CHANGED_PHONE);
			const changedId = await createMethod(customer.id, CHANGED_PHONE);

			const updated = await app.request<Subscription>(
				"PUT",
				`/subscriptions/${subscription.id}`,
				{ payment_method_id: changedId },
			);
			expect(updated.status, JSON.stringify(updated.json)).toBe(200);

			await app.waitFor(
				() => dunningState(subscription.id),
				(state) => state.failedAttempts === before.failedAttempts + 1,
				15_000,
			);
			expect(await dunningState(subscription.id)).toMatchObject({
				attempt_count: before.attempt_count,
				next_payment_attempt: before.next_payment_attempt,
			});
			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			const promptsBefore = pushes.length;

			refusedPhone = null;
			await app.advance(
				clock.id,
				new Date(before.next_payment_attempt!.getTime() + SECOND_MS),
			);
			await app.waitFor(
				async () => pushes.length,
				(count) => count > promptsBefore,
				10_000,
			);
			expect(pushes[promptsBefore]?.phone).toBe(digits(CHANGED_PHONE));
			expect((await dunningState(subscription.id)).attempt_count).toBe(
				before.attempt_count + 1,
			);
		}, 180_000);
	},
);
