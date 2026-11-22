import {
	CollectionMethod,
	Currency,
	InvoiceStatus,
	PaymentProviders,
	Price,
	Product,
	SubscriptionStatus,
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
const START = new Date("2030-01-01T07:00:00Z");
const PERIOD_END = new Date("2030-02-01T07:00:00Z");
const RENEWED_AT = new Date("2030-02-01T07:00:01Z");
const HOUR_MS = 60 * 60 * 1000;
const STK_PUSH_PATH = "/mpesa/stkpush/v1/processrequest";
const INVALID_CREDENTIALS = {
	data: null,
	error: {
		status: 400,
		statusText: "Bad Request",
		errorCode: "400.008.01",
		errorMessage: "Invalid credentials",
	},
};

type Subscription = { id: string; status: string };
type InvoiceRow = {
	id: string;
	status: string;
	dunning_started_at: Date | null;
	next_payment_attempt: Date | null;
};

describe.skipIf(skip !== null)(
	"a renewal whose payment request runs out of attempts on a test clock (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;
		let refusePrompts = false;

		beforeAll(async () => {
			app = await createTestClockApp();
			const original = simulatorFetch.createSimulatorFetch;
			vi.spyOn(simulatorFetch, "createSimulatorFetch").mockImplementation(
				(deps) => {
					const inner = original(deps);
					const refusing = async (path: string, init?: { body?: string }) =>
						refusePrompts && path === STK_PUSH_PATH
							? INVALID_CREDENTIALS
							: inner(path, init);
					return refusing as unknown as typeof $fetch;
				},
			);
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		afterEach(() => {
			refusePrompts = false;
		});

		const getSubscription = async (id: string) =>
			(await app.request<Subscription>("GET", `/subscriptions/${id}`)).json;

		const subscribe = async (clockId: string) => {
			const internalAdapter = app.context.internalAdapter;
			const product = await internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: "Pro",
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
			const phone = "+254711200001";
			const customer = await app.customer(clockId, phone);
			const method = await app.request<{ id: string }>(
				"POST",
				"/payment_methods",
				{
					customer_id: customer.id,
					phone_number: phone,
					provider: PaymentProviders.DARAJA,
				},
			);
			expect(method.status, JSON.stringify(method.json)).toBeLessThan(300);
			const created = await app.request<Subscription>(
				"POST",
				"/subscriptions",
				{
					customer_id: customer.id,
					payment_method_id: method.json.id,
					items: [{ price_id: price.id, quantity: 1 }],
					collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
				},
			);
			expect(created.status, JSON.stringify(created.json)).toBeLessThan(300);
			const { rows } = await app.database.pool.query<{ id: string }>(
				"select id from payment_intents where subscription_id = $1",
				[stripPrefix(created.json.id)],
			);
			const confirmed = await app.request(
				"POST",
				`/payment_intents/${addPrefix("payment_intents", rows[0]!.id)}/confirm`,
				{},
			);
			expect(confirmed.status, JSON.stringify(confirmed.json)).toBe(200);
			await app.waitFor(
				() => getSubscription(created.json.id),
				(sub) => sub.status === SubscriptionStatus.ACTIVE,
			);
			return created.json;
		};

		const renewalInvoice = async (subscriptionId: string) => {
			const { rows } = await app.database.pool.query<InvoiceRow>(
				`select id, status, dunning_started_at, next_payment_attempt
				   from invoices where subscription_id = $1 and period_start = $2`,
				[stripPrefix(subscriptionId), PERIOD_END],
			);
			if (!rows[0]) throw new Error("The renewal has no invoice");
			return rows[0];
		};

		it("records the dunning start at the clock's time, plans the next retry 1 hour later and keeps the invoice OPEN", async () => {
			const clock = await app.clock("exhausted payment request", START);
			const subscription = await subscribe(clock.id);
			refusePrompts = true;

			await app.advance(clock.id, RENEWED_AT);

			const failed = await app.waitFor(
				() => renewalInvoice(subscription.id),
				(invoice) => invoice.dunning_started_at !== null,
			);
			const retryAt = new Date(PERIOD_END.getTime() + HOUR_MS);
			expect(failed).toMatchObject({
				status: InvoiceStatus.OPEN,
				dunning_started_at: PERIOD_END,
				next_payment_attempt: retryAt,
			});
			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.PAST_DUE,
			);

			await app.advance(clock.id, new Date(retryAt.getTime() + 1_000));

			const retried = await app.waitFor(
				() => renewalInvoice(subscription.id),
				(invoice) =>
					invoice.next_payment_attempt !== null &&
					invoice.next_payment_attempt.getTime() > retryAt.getTime(),
			);
			expect(retried).toMatchObject({
				status: InvoiceStatus.OPEN,
				dunning_started_at: PERIOD_END,
				next_payment_attempt: new Date(retryAt.getTime() + HOUR_MS),
			});
			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.PAST_DUE,
			);
		}, 180_000);
	},
);
