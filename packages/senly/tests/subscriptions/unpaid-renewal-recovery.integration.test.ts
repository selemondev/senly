import {
	BenefitGrantStatus,
	BenefitType,
	CollectionMethod,
	CreditNoteOutcome,
	CreditNoteReason,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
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
import * as z from "zod";

import { addPrefix, stripPrefix } from "@/core/db/utils";
import { markSimulatorRequest } from "@/core/providers/daraja/simulator";
import * as simulatorFetch from "@/core/providers/daraja/simulator/fetch";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import {
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const PRO = 150_000;
const START = new Date("2030-01-01T00:00:00Z");
const FEB_1 = new Date("2030-02-01T00:00:00Z");
const SECOND_MS = 1_000;

type Subscription = { id: string; status: string };
type Outcome = { kind: "payment"; network: "mpesa"; outcome: string };
type Push = {
	phone: string;
	shillings: number;
	busy: boolean;
	checkoutId: string | null;
};
type InvoiceRow = {
	id: string;
	status: string;
	total: number;
	amount_due: number;
	amount_paid: number;
	period_start: Date;
	created_at: Date;
	attempt_count: number;
	next_payment_attempt: Date | null;
};

const BUSY_RESULT = {
	ResultCode: 1001,
	ResultDesc:
		"Unable to lock subscriber, a transaction is already in process for the current subscriber.",
};
const STK_PUSH_PATH = "/mpesa/stkpush/v1/processrequest";
const STK_QUERY_PATH = "/mpesa/stkpushquery/v1/query";

const StkCallbackEnvelopeSchema = z.object({
	Body: z.object({
		stkCallback: z.object({
			MerchantRequestID: z.string().optional(),
			CheckoutRequestID: z.string(),
		}),
	}),
});

const StkPushDataSchema = z.object({
	CheckoutRequestID: z.string().optional(),
});

describe.skipIf(skip !== null)(
	"renewals and recovery after a subscription becomes unpaid (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;
		let phoneSeq = 0;
		let planSeq = 0;
		const pushes: Push[] = [];
		const heldIds = new Set<string>();
		const heldDeliveries = new Map<string, () => Promise<Response>>();
		let busyCallbacks = 0;
		let holdNext = false;

		beforeAll(async () => {
			app = await createTestClockApp();
			const original = simulatorFetch.createSimulatorFetch;
			vi.spyOn(simulatorFetch, "createSimulatorFetch").mockImplementation(
				(deps) => {
					const inner = original({
						...deps,
						deliver: async (request) => {
							const body: unknown = await request
								.clone()
								.json()
								.catch(() => null);
							const parsed = StkCallbackEnvelopeSchema.safeParse(body);
							const callback = parsed.success
								? parsed.data.Body.stkCallback
								: null;
							const checkoutId = callback?.CheckoutRequestID;
							if (checkoutId !== undefined && heldIds.has(checkoutId)) {
								heldDeliveries.set(checkoutId, () => deps.deliver(request));
								return new Response("held");
							}
							if (checkoutId !== undefined && busyCallbacks > 0) {
								busyCallbacks -= 1;
								const push = pushes.find((p) => p.checkoutId === checkoutId);
								if (push) push.busy = true;
								const busyBody = {
									Body: {
										stkCallback: {
											MerchantRequestID: callback?.MerchantRequestID,
											CheckoutRequestID: checkoutId,
											...BUSY_RESULT,
										},
									},
								};
								return deps.deliver(
									markSimulatorRequest(
										new Request(request.url, {
											method: "POST",
											headers: { "content-type": "application/json" },
											body: JSON.stringify(busyBody),
										}),
									),
								);
							}
							return deps.deliver(request);
						},
					});
					const wrapped = async (path: string, init?: { body?: string }) => {
						const payload = JSON.parse(init?.body ?? "{}");
						if (path === STK_PUSH_PATH) {
							const result = await inner(path, init);
							const parsedData = StkPushDataSchema.safeParse(result.data);
							const checkoutRequestId = parsedData.success
								? parsedData.data.CheckoutRequestID
								: undefined;
							pushes.push({
								phone: String(payload.PhoneNumber),
								shillings: Number(payload.Amount),
								busy: false,
								checkoutId: checkoutRequestId ?? null,
							});
							if (holdNext && checkoutRequestId) {
								heldIds.add(checkoutRequestId);
								holdNext = false;
							}
							return result;
						}
						if (
							path === STK_QUERY_PATH &&
							heldIds.has(payload.CheckoutRequestID)
						) {
							return {
								data: {
									ResponseCode: "0",
									ResponseDescription:
										"The service request has been accepted successfully",
									MerchantRequestID: crypto.randomUUID(),
									CheckoutRequestID: payload.CheckoutRequestID,
									ResultCode: "1037",
									ResultDesc: "DS timeout user cannot be reached",
								},
								error: null,
							};
						}
						return inner(path, init);
					};
					return wrapped;
				},
			);
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		afterEach(() => {
			pushes.length = 0;
			heldIds.clear();
			heldDeliveries.clear();
			busyCallbacks = 0;
			holdNext = false;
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
			const benefit = await internalAdapter.createBenefit({
				type: BenefitType.CUSTOM,
				name: `Pro benefit ${planSeq}`,
				slug: `pro-benefit-${planSeq}-${crypto.randomUUID().slice(0, 8)}`,
				properties: {},
			});
			await internalAdapter.attachProductBenefit(product.id, benefit.id);
			return price.id;
		};

		const queueOutcomes = async (clockId: string, outcomes: string[]) => {
			const body = {
				outcomes: outcomes.map((outcome): Outcome => ({
					kind: "payment",
					network: "mpesa",
					outcome,
				})),
			};
			const queued = await app.request(
				"POST",
				`/test_clocks/${clockId}/outcomes`,
				body,
			);
			expect(queued.status, JSON.stringify(queued.json)).toBe(200);
		};

		const getSubscription = async (id: string) =>
			(await app.request<Subscription>("GET", `/subscriptions/${id}`)).json;

		const grantStatuses = async (subscriptionId: string) => {
			const { rows } = await app.database.pool.query<{ status: string }>(
				"select status from benefit_grants where subscription_id = $1 order by created_at",
				[stripPrefix(subscriptionId)],
			);
			return rows.map((row) => row.status);
		};

		const subscribe = async (
			clockId: string,
			dunning?: { endAction: "CANCEL" | "PAST_DUE" },
		) => {
			phoneSeq += 1;
			const phone = `+2547110${String(phoneSeq).padStart(5, "0")}`;
			const priceId = await seedPro();
			const customer = await app.customer(clockId, phone);
			const method = await app.request<{ id: string }>(
				"POST",
				"/payment_methods",
				{
					customer_id: customer.id,
					phone_number: phone,
					provider: "DARAJA",
				},
			);
			expect(method.status, JSON.stringify(method.json)).toBeLessThan(300);
			const created = await app.request<Subscription>(
				"POST",
				"/subscriptions",
				{
					customer_id: customer.id,
					payment_method_id: method.json.id,
					items: [{ price_id: priceId, quantity: 1 }],
					collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
					...(dunning && { dunning }),
				},
			);
			expect(created.status, JSON.stringify(created.json)).toBeLessThan(300);
			const { rows } = await app.database.pool.query<{ id: string }>(
				"select id from payment_intents where subscription_id = $1",
				[stripPrefix(created.json.id)],
			);
			expect(rows).toHaveLength(1);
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
			await app.waitFor(
				() => grantStatuses(created.json.id),
				(statuses) =>
					statuses.length === 1 && statuses[0] === BenefitGrantStatus.GRANTED,
			);
			pushes.length = 0;
			return {
				subscription: created.json,
				customer,
				methodId: method.json.id,
			};
		};

		const invoicesOf = async (subscriptionId: string) =>
			(
				await app.database.pool.query<InvoiceRow>(
					`select id, status, total::int, amount_due::int, amount_paid::int,
					        period_start, created_at, attempt_count, next_payment_attempt
					   from invoices
					  where subscription_id = $1
					  order by period_start, created_at`,
					[stripPrefix(subscriptionId)],
				)
			).rows;

		const renewalInvoice = async (
			subscriptionId: string,
			periodStart: Date,
		) => {
			const invoice = (await invoicesOf(subscriptionId)).find(
				(row) => row.period_start.getTime() === periodStart.getTime(),
			);
			if (!invoice) throw new Error("The period has no invoice");
			return invoice;
		};

		const intentsOf = async (invoiceId: string) =>
			(
				await app.database.pool.query<{
					status: string;
					amount: number;
					provider_transaction_id: string | null;
				}>(
					`select pi.status, pi.amount::int, a.provider_reference as provider_transaction_id
					   from payment_intents pi left join payment_attempts a on a.id = pi.latest_attempt_id where pi.invoice_id = $1 order by pi.created_at, pi.id`,
					[invoiceId],
				)
			).rows;

		const advanceRetries = async (
			clockId: string,
			subscriptionId: string,
			until: Date,
		) => {
			for (let guard = 0; guard < 12; guard++) {
				const subscription = await getSubscription(subscriptionId);
				if (subscription.status !== SubscriptionStatus.PAST_DUE) return;
				const invoice = await renewalInvoice(subscriptionId, FEB_1);
				if (!invoice.next_payment_attempt) return;
				const target = new Date(
					invoice.next_payment_attempt.getTime() + SECOND_MS,
				);
				if (target.getTime() > until.getTime()) return;
				await app.advance(clockId, target);
			}
		};

		const failFirstRenewal = async (
			clockId: string,
			subscriptionId: string,
		) => {
			await app.advance(clockId, new Date("2030-02-01T00:00:01Z"));
			expect((await getSubscription(subscriptionId)).status).toBe(
				SubscriptionStatus.PAST_DUE,
			);
		};

		const toUnpaid = async (clockId: string, subscriptionId: string) => {
			await failFirstRenewal(clockId, subscriptionId);
			await advanceRetries(
				clockId,
				subscriptionId,
				new Date("2030-02-17T00:00:00Z"),
			);
			await app.advance(clockId, new Date("2030-02-17T00:00:01Z"));
			expect((await getSubscription(subscriptionId)).status).toBe(
				SubscriptionStatus.UNPAID,
			);
		};

		const payInvoice = async (
			invoiceId: string,
			methodId: string,
			amount?: number,
		) => {
			const paid = await app.request(
				"POST",
				`/invoices/${addPrefix("invoices", invoiceId)}/pay`,
				{
					payment_method_id: methodId,
					...(amount !== undefined && { amount }),
				},
			);
			expect(paid.status, JSON.stringify(paid.json)).toBe(200);
		};

		it("creates one DRAFT KES 1,500 invoice for 1 Mar and for 1 Apr, none OPEN, with no prompt or retry", async () => {
			const clock = await app.clock("unpaid keeps renewing", START);
			const { subscription } = await subscribe(clock.id);
			await queueOutcomes(clock.id, Array(4).fill("insufficient_funds"));
			await toUnpaid(clock.id, subscription.id);
			const promptsAtUnpaid = pushes.length;

			await app.advance(clock.id, new Date("2030-03-01T02:00:00Z"));
			await app.advance(clock.id, new Date("2030-04-01T02:00:00Z"));

			const afterFebruary = (await invoicesOf(subscription.id)).filter(
				(row) => row.period_start.getTime() > FEB_1.getTime(),
			);
			expect(
				afterFebruary.map((row) => ({
					period: row.period_start.toISOString(),
					status: row.status,
					total: row.total,
					attempts: row.attempt_count,
				})),
			).toEqual([
				{
					period: "2030-03-01T00:00:00.000Z",
					status: InvoiceStatus.DRAFT,
					total: PRO,
					attempts: 0,
				},
				{
					period: "2030-04-01T00:00:00.000Z",
					status: InvoiceStatus.DRAFT,
					total: PRO,
					attempts: 0,
				},
			]);
			expect(pushes.length).toBe(promptsAtUnpaid);
		}, 300_000);

		it("returns the subscription to ACTIVE when the February invoice is paid on 20 Mar", async () => {
			const clock = await app.clock("pay after unpaid", START);
			const { subscription, methodId } = await subscribe(clock.id);
			await queueOutcomes(clock.id, Array(4).fill("insufficient_funds"));
			await toUnpaid(clock.id, subscription.id);
			await app.advance(clock.id, new Date("2030-03-01T02:00:00Z"));
			await queueOutcomes(clock.id, ["success"]);
			await app.advance(clock.id, new Date("2030-03-20T00:00:00Z"));

			const february = await renewalInvoice(subscription.id, FEB_1);
			expect(february.status).toBe(InvoiceStatus.UNCOLLECTIBLE);
			await payInvoice(february.id, methodId);

			await app.waitFor(
				async () => (await renewalInvoice(subscription.id, FEB_1)).status,
				(status) => status === InvoiceStatus.PAID,
			);
			await app.waitFor(
				async () => (await getSubscription(subscription.id)).status,
				(status) => status === SubscriptionStatus.ACTIVE,
				10_000,
			);
		}, 300_000);

		it("returns the subscription to ACTIVE when the February invoice is paid after the merchant finalizes the 1 Mar invoice made while UNPAID", async () => {
			const clock = await app.clock("finalized draft after unpaid", START);
			const { subscription, methodId } = await subscribe(clock.id);
			await queueOutcomes(clock.id, Array(4).fill("insufficient_funds"));
			await toUnpaid(clock.id, subscription.id);
			await app.advance(clock.id, new Date("2030-03-01T02:00:00Z"));
			const march = await renewalInvoice(
				subscription.id,
				new Date("2030-03-01T00:00:00Z"),
			);
			const finalized = await app.request(
				"POST",
				`/invoices/${addPrefix("invoices", march.id)}/finalize`,
				{},
			);
			expect(finalized.status, JSON.stringify(finalized.json)).toBe(200);
			await queueOutcomes(clock.id, ["success"]);
			await app.advance(clock.id, new Date("2030-03-20T00:00:00Z"));
			const promptsBefore = pushes.length;

			const february = await renewalInvoice(subscription.id, FEB_1);
			await payInvoice(february.id, methodId);

			await app.waitFor(
				async () => (await getSubscription(subscription.id)).status,
				(status) => status === SubscriptionStatus.ACTIVE,
				10_000,
			);
			expect(
				(
					await renewalInvoice(
						subscription.id,
						new Date("2030-03-01T00:00:00Z"),
					)
				).status,
			).toBe(InvoiceStatus.OPEN);
			expect(pushes.length).toBe(promptsBefore + 1);
		}, 300_000);

		it("marks the invoice PAID, returns to ACTIVE and grants benefits when a KES 1,500 balance is applied while UNPAID", async () => {
			const clock = await app.clock("balance after unpaid", START);
			const { subscription, customer } = await subscribe(clock.id);
			await queueOutcomes(clock.id, Array(4).fill("insufficient_funds"));
			await toUnpaid(clock.id, subscription.id);
			await app.waitFor(
				() => grantStatuses(subscription.id),
				(statuses) => statuses.every((s) => s === BenefitGrantStatus.REVOKED),
			);
			await app.advance(clock.id, new Date("2030-02-20T00:00:00Z"));

			const credit = await app.request(
				"POST",
				`/customers/${customer.id}/balance_transactions`,
				{
					amount: PRO,
					currency: Currency.KES,
					description: "Goodwill credit",
				},
			);
			expect(credit.status, JSON.stringify(credit.json)).toBe(201);
			const february = await renewalInvoice(subscription.id, FEB_1);
			const applied = await app.request(
				"POST",
				`/invoices/${addPrefix("invoices", february.id)}/apply_balance`,
				{},
			);
			expect(applied.status, JSON.stringify(applied.json)).toBe(200);

			expect((await renewalInvoice(subscription.id, FEB_1)).status).toBe(
				InvoiceStatus.PAID,
			);
			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.ACTIVE,
			);
			await app.waitFor(
				() => grantStatuses(subscription.id),
				(statuses) => statuses.includes(BenefitGrantStatus.GRANTED),
			);
		}, 300_000);

		it("returns to ACTIVE and sends no prompt for an OPEN auto-advancing invoice finalized after UNPAID when the February invoice is paid", async () => {
			const clock = await app.clock("legacy open invoice after unpaid", START);
			const { subscription, methodId } = await subscribe(clock.id);
			await queueOutcomes(clock.id, Array(4).fill("insufficient_funds"));
			await toUnpaid(clock.id, subscription.id);
			await app.advance(clock.id, new Date("2030-03-01T02:00:00Z"));
			const march = await renewalInvoice(
				subscription.id,
				new Date("2030-03-01T00:00:00Z"),
			);
			await app.database.pool.query(
				`update invoices
				    set status = 'OPEN', auto_advance = true, amount_due = total,
				        finalized_at = '2030-03-01T02:00:00Z', vat_basis = 'cash',
				        number = 'L-' || right(replace(id::text, '-', ''), 16)
				  where id = $1`,
				[march.id],
			);
			await queueOutcomes(clock.id, ["success"]);
			await app.advance(clock.id, new Date("2030-03-20T00:00:00Z"));
			const promptsBefore = pushes.length;

			await payInvoice(
				(await renewalInvoice(subscription.id, FEB_1)).id,
				methodId,
			);
			await app.waitFor(
				async () => (await getSubscription(subscription.id)).status,
				(status) => status === SubscriptionStatus.ACTIVE,
				10_000,
			);
			await app.advance(clock.id, new Date("2030-03-31T00:00:00Z"));

			expect(pushes.length).toBe(promptsBefore + 1);
			expect(await intentsOf(march.id)).toEqual([]);
		}, 300_000);

		it("cancels the subscription and marks the February invoice uncollectible after 4 failed prompts when the end action is CANCEL", async () => {
			const clock = await app.clock("end action cancel", START);
			const { subscription } = await subscribe(clock.id, {
				endAction: "CANCEL",
			});
			await queueOutcomes(clock.id, Array(4).fill("insufficient_funds"));
			await failFirstRenewal(clock.id, subscription.id);
			await advanceRetries(
				clock.id,
				subscription.id,
				new Date("2030-02-17T00:00:00Z"),
			);
			await app.advance(clock.id, new Date("2030-02-17T00:00:01Z"));

			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.CANCELED,
			);
			expect((await renewalInvoice(subscription.id, FEB_1)).status).toBe(
				InvoiceStatus.UNCOLLECTIBLE,
			);
			expect(pushes).toHaveLength(4);
			await app.advance(clock.id, new Date("2030-03-01T02:00:00Z"));
			expect(pushes).toHaveLength(4);
			expect(
				(await invoicesOf(subscription.id)).filter(
					(row) => row.period_start.getTime() > FEB_1.getTime(),
				),
			).toEqual([]);
		}, 300_000);

		it("keeps the subscription PAST_DUE with the February invoice OPEN and no fifth prompt after 4 failed prompts when the end action is PAST_DUE", async () => {
			const clock = await app.clock("end action past due", START);
			const { subscription } = await subscribe(clock.id, {
				endAction: "PAST_DUE",
			});
			await queueOutcomes(clock.id, Array(5).fill("insufficient_funds"));
			await failFirstRenewal(clock.id, subscription.id);
			await advanceRetries(
				clock.id,
				subscription.id,
				new Date("2030-02-17T00:00:00Z"),
			);
			await app.advance(clock.id, new Date("2030-02-17T00:00:01Z"));
			await app.advance(clock.id, new Date("2030-02-28T00:00:00Z"));

			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			expect(await renewalInvoice(subscription.id, FEB_1)).toMatchObject({
				status: InvoiceStatus.OPEN,
				next_payment_attempt: null,
			});
			expect(pushes).toHaveLength(4);
		}, 300_000);

		it("captures a late paid result for the 10 Feb prompt once after the CANCEL end action and leaves the subscription CANCELED", async () => {
			const clock = await app.clock("late paid after cancel", START);
			const { subscription } = await subscribe(clock.id, {
				endAction: "CANCEL",
			});
			await queueOutcomes(clock.id, [
				"insufficient_funds",
				"insufficient_funds",
				"insufficient_funds",
				"success",
			]);
			await failFirstRenewal(clock.id, subscription.id);
			await advanceRetries(
				clock.id,
				subscription.id,
				new Date("2030-02-09T23:59:00Z"),
			);
			holdNext = true;
			await advanceRetries(
				clock.id,
				subscription.id,
				new Date("2030-02-11T00:00:00Z"),
			);
			const heldCheckout = [...heldIds][0];
			expect(heldCheckout).toBeDefined();
			await advanceRetries(
				clock.id,
				subscription.id,
				new Date("2030-02-17T00:00:00Z"),
			);
			await app.advance(clock.id, new Date("2030-02-17T00:00:01Z"));
			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.CANCELED,
			);
			await app.advance(clock.id, new Date("2030-02-18T00:00:00Z"));
			const promptsBefore = pushes.length;

			heldIds.delete(heldCheckout!);
			await heldDeliveries.get(heldCheckout!)!();
			await app.advance(clock.id, new Date("2030-02-18T01:00:00Z"));

			const february = await app.waitFor(
				() => renewalInvoice(subscription.id, FEB_1),
				(invoice) => invoice.status === InvoiceStatus.PAID,
			);
			expect(february).toMatchObject({ amount_paid: PRO, amount_due: 0 });
			expect(
				(await intentsOf(february.id))
					.filter((intent) => intent.status === PaymentIntentStatus.SUCCEEDED)
					.map((intent) => intent.amount),
			).toEqual([PRO]);
			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.CANCELED,
			);
			expect(pushes.length).toBe(promptsBefore);
			expect(await app.ledgerViolations()).toEqual([]);
		}, 300_000);

		it("captures KES 1,500 once and recovers when the 10 Feb prompt is paid on 18 Feb", async () => {
			const clock = await app.clock("late paid result", START);
			const { subscription } = await subscribe(clock.id);
			await queueOutcomes(clock.id, [
				"insufficient_funds",
				"insufficient_funds",
				"insufficient_funds",
				"success",
			]);
			await failFirstRenewal(clock.id, subscription.id);
			await advanceRetries(
				clock.id,
				subscription.id,
				new Date("2030-02-09T23:59:00Z"),
			);
			holdNext = true;
			await advanceRetries(
				clock.id,
				subscription.id,
				new Date("2030-02-11T00:00:00Z"),
			);
			const heldCheckout = [...heldIds][0];
			expect(heldCheckout).toBeDefined();
			await advanceRetries(
				clock.id,
				subscription.id,
				new Date("2030-02-17T00:00:00Z"),
			);
			await app.advance(clock.id, new Date("2030-02-17T00:00:01Z"));
			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.UNPAID,
			);
			await app.advance(clock.id, new Date("2030-02-18T00:00:00Z"));
			const promptsBefore = pushes.length;

			const release = heldDeliveries.get(heldCheckout!);
			expect(release).toBeDefined();
			heldIds.delete(heldCheckout!);
			await release!();
			await app.advance(clock.id, new Date("2030-02-18T01:00:00Z"));

			const february = await app.waitFor(
				() => renewalInvoice(subscription.id, FEB_1),
				(invoice) => invoice.status === InvoiceStatus.PAID,
			);
			expect(february).toMatchObject({ amount_paid: PRO, amount_due: 0 });
			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.ACTIVE,
			);
			const captured = (await intentsOf(february.id)).filter(
				(intent) => intent.status === PaymentIntentStatus.SUCCEEDED,
			);
			expect(captured.map((intent) => intent.amount)).toEqual([PRO]);
			expect(pushes.length).toBe(promptsBefore);
			const { rows: refunds } = await app.database.pool.query(
				"select id from refunds",
			);
			expect(refunds).toEqual([]);
			expect(await app.ledgerViolations()).toEqual([]);
		}, 300_000);

		it("keeps the subscription PAST_DUE after a KES 500 part payment on 3 Feb and asks for KES 1,000 on 5 Feb", async () => {
			const clock = await app.clock("part payment", START);
			const { subscription, methodId } = await subscribe(clock.id);
			await queueOutcomes(clock.id, [
				"insufficient_funds",
				"insufficient_funds",
				"success",
				"insufficient_funds",
			]);
			await failFirstRenewal(clock.id, subscription.id);
			await advanceRetries(
				clock.id,
				subscription.id,
				new Date("2030-02-03T00:00:00Z"),
			);
			await app.advance(clock.id, new Date("2030-02-03T00:00:00Z"));
			expect(pushes).toHaveLength(2);

			const february = await renewalInvoice(subscription.id, FEB_1);
			await payInvoice(february.id, methodId, 50_000);
			await app.waitFor(
				() => renewalInvoice(subscription.id, FEB_1),
				(invoice) => invoice.amount_paid === 50_000,
			);
			expect(await renewalInvoice(subscription.id, FEB_1)).toMatchObject({
				status: InvoiceStatus.OPEN,
				amount_paid: 50_000,
				amount_due: 100_000,
			});
			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.PAST_DUE,
			);

			const before = pushes.length;
			await advanceRetries(
				clock.id,
				subscription.id,
				new Date("2030-02-05T23:59:00Z"),
			);
			await app.advance(clock.id, new Date("2030-02-05T23:59:00Z"));
			expect(pushes.slice(before).map((push) => push.shillings)).toEqual([
				1_000,
			]);
		}, 300_000);

		it("marks the invoice PAID, returns to ACTIVE and stops the 10 Feb and 17 Feb jobs after a full credit note on 6 Feb", async () => {
			const clock = await app.clock("credit note", START);
			const { subscription } = await subscribe(clock.id);
			await queueOutcomes(clock.id, [
				"insufficient_funds",
				"insufficient_funds",
				"insufficient_funds",
			]);
			await failFirstRenewal(clock.id, subscription.id);
			await advanceRetries(
				clock.id,
				subscription.id,
				new Date("2030-02-06T00:00:00Z"),
			);
			await app.advance(clock.id, new Date("2030-02-06T00:00:00Z"));
			const february = await renewalInvoice(subscription.id, FEB_1);
			expect(february.status).toBe(InvoiceStatus.OPEN);

			const note = await app.request("POST", "/credit_notes", {
				invoice_id: addPrefix("invoices", february.id),
				amount: PRO,
				outcome: CreditNoteOutcome.REDUCE_AMOUNT_DUE,
				reason: CreditNoteReason.ORDER_CHANGE,
			});
			expect(note.status, JSON.stringify(note.json)).toBe(201);

			expect((await renewalInvoice(subscription.id, FEB_1)).status).toBe(
				InvoiceStatus.PAID,
			);
			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.ACTIVE,
			);
			const before = pushes.length;
			await app.advance(clock.id, new Date("2030-02-10T12:00:00Z"));
			await app.advance(clock.id, new Date("2030-02-17T12:00:00Z"));
			expect(pushes.length).toBe(before);
			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.ACTIVE,
			);
		}, 300_000);

		it("does not count a retry the provider answers as busy and still prompts 4 times before UNPAID", async () => {
			const clock = await app.clock("busy retry", START);
			const { subscription } = await subscribe(clock.id);
			await queueOutcomes(clock.id, Array(5).fill("insufficient_funds"));
			await failFirstRenewal(clock.id, subscription.id);
			busyCallbacks = 1;
			const first = await renewalInvoice(subscription.id, FEB_1);
			await app.advance(
				clock.id,
				new Date(first.next_payment_attempt!.getTime() + SECOND_MS),
			);
			const afterBusy = await app.waitFor(
				() => renewalInvoice(subscription.id, FEB_1),
				(invoice) =>
					invoice.next_payment_attempt!.getTime() >
					first.next_payment_attempt!.getTime(),
			);
			expect(pushes.some((push) => push.busy)).toBe(true);
			expect(afterBusy.attempt_count).toBe(1);

			await advanceRetries(
				clock.id,
				subscription.id,
				new Date("2030-02-17T00:00:00Z"),
			);
			await app.advance(clock.id, new Date("2030-02-17T00:00:01Z"));

			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.UNPAID,
			);
			expect(pushes.filter((push) => !push.busy)).toHaveLength(4);
		}, 300_000);

		it("keeps the 1 Mar draft DRAFT with no prompt after recovery on 20 Mar, then invoices one KES 1,500 period on 1 Apr and no period twice", async () => {
			const clock = await app.clock("after recovery", START);
			const { subscription, methodId } = await subscribe(clock.id);
			await queueOutcomes(clock.id, Array(4).fill("insufficient_funds"));
			await toUnpaid(clock.id, subscription.id);
			await app.advance(clock.id, new Date("2030-03-01T02:00:00Z"));
			await queueOutcomes(clock.id, ["success"]);
			await app.advance(clock.id, new Date("2030-03-20T00:00:00Z"));
			const february = await renewalInvoice(subscription.id, FEB_1);
			await payInvoice(february.id, methodId);
			await app.waitFor(
				async () => (await getSubscription(subscription.id)).status,
				(status) => status === SubscriptionStatus.ACTIVE,
				10_000,
			);
			const recoveredAt = new Date("2030-03-20T00:00:00Z");
			const promptsAtRecovery = pushes.length;

			await app.advance(clock.id, new Date("2030-03-31T00:00:00Z"));

			expect(
				(
					await renewalInvoice(
						subscription.id,
						new Date("2030-03-01T00:00:00Z"),
					)
				).status,
			).toBe(InvoiceStatus.DRAFT);
			expect(pushes.length).toBe(promptsAtRecovery);

			await app.advance(clock.id, new Date("2030-04-01T02:00:00Z"));

			const rows = await invoicesOf(subscription.id);
			expect(
				rows
					.filter((row) => row.period_start.getTime() > recoveredAt.getTime())
					.map((row) => ({
						total: row.total,
						period: row.period_start.toISOString(),
					})),
			).toEqual([{ total: PRO, period: "2030-04-01T00:00:00.000Z" }]);
			expect(
				(
					await renewalInvoice(
						subscription.id,
						new Date("2030-03-01T00:00:00Z"),
					)
				).status,
			).toBe(InvoiceStatus.DRAFT);
			const periods = rows.map((row) => row.period_start.toISOString());
			expect(new Set(periods).size).toBe(periods.length);
		}, 300_000);
	},
);
