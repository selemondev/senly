import { randomUUID } from "node:crypto";

import {
	BillingInterval,
	CollectionMethod,
	Currency,
	Model,
	Price,
	Product,
	ProrationBehavior,
	TaxBehavior,
	UsageAggregation,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { fixedClock, runWithClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import { defineSenlyPlugin } from "@/core/plugins/types";
import {
	meterCreateSchema,
	priceCreateSchema,
	usageEventCreateSchema,
} from "@/core/schemas";

import {
	billingAppUnavailable,
	DIALECTS,
	startBillingApp,
	type BillingApp,
} from "../discounts/billing-app";

type Json = string | number | boolean | null | Json[] | JsonObject;
type JsonObject = { [key: string]: Json | undefined };

type Created = { id: string };
type Totals = { subtotal: number; tax: number; total: number };
type SessionView = {
	amount_subtotal: number;
	amount_tax: number;
	amount_total: number;
	line_items: { unit_amount: number | null }[];
};
type ItemView = {
	amount: number;
	discount_amount: number;
	tax_amount: number;
	quantity: number;
};
type InvoiceView = Totals & { amount_due: number };
type CreditNote = {
	amount: number;
	tax: number;
	lines: { amount: number; tax: number }[];
};
type Quote = {
	total_amount: number;
	line_items: { amount: number; tax_amount: number }[];
};
type LineRow = {
	amount: number | string;
	tax_amount: number | string;
	unit_amount: number | string;
	quantity: number | string;
};

const PRO_GROSS = 150_000;
const PRO_NET = 129_310;
const PRO_VAT = 20_690;
const BUSINESS_GROSS = 300_000;
const DAY_MS = 24 * 60 * 60 * 1000;

const inclusiveNet = (gross: number) => Math.round((gross * 100) / 116);

const describeLive =
	billingAppUnavailable() === null ? describe : describe.skip;

describeLive.each(DIALECTS)("VAT-inclusive prices on %s", (dialect) => {
	let app: BillingApp;
	let seq = 0;

	beforeAll(async () => {
		app = await startBillingApp(dialect);
	}, 600_000);

	afterAll(async () => {
		await app?.teardown();
	}, 120_000);

	const created = async <T>(path: string, body: JsonObject): Promise<T> => {
		const result = await app.request<T>("POST", path, body);
		expect([200, 201], `${path}: ${JSON.stringify(result.json)}`).toContain(
			result.status,
		);
		return result.json;
	};

	const newCustomer = () => {
		seq += 1;
		return created<Created & { email: string }>("/customers", {
			email: `inclusive-${seq}-${randomUUID().slice(0, 8)}@example.co.ke`,
			first_name: "Wanjiku",
			phone_number: `+2547${String(30_000_000 + seq).slice(-8)}`,
		});
	};

	const taxedProduct = (tax = 16) =>
		created<Created>("/products", {
			name: `Pro ${randomUUID().slice(0, 8)}`,
			type: Product.SERVICE,
			tax,
		});

	const oneTimePrice = async (
		taxBehavior: TaxBehavior,
		unitAmount: number,
		tax = 16,
	) =>
		created<Created & { tax_behavior: string }>("/prices", {
			product_id: (await taxedProduct(tax)).id,
			unit_amount: unitAmount,
			currency: Currency.KES,
			type: Price.ONE_TIME,
			tax_behavior: taxBehavior,
		});

	const tenPercentOff = () => {
		seq += 1;
		return created<Created>("/discounts", {
			code: `SAVE10-${seq}-${randomUUID().slice(0, 6).toUpperCase()}`,
			type: "PERCENTAGE",
			percent_off: 10,
			minimum_amount: 0,
			maximum_discount_amount: 0,
			applies_to_all_products: true,
			applies_to_all_prices: true,
		});
	};

	const monthlyPrice = async (taxBehavior: TaxBehavior, unitAmount: number) =>
		created<Created>("/prices", {
			product_id: (await taxedProduct()).id,
			unit_amount: unitAmount,
			currency: Currency.KES,
			type: Price.RECURRING,
			billing_interval: BillingInterval.MONTH,
			billing_interval_count: 1,
			tax_behavior: taxBehavior,
		});

	const invoiceTotals = async (priceId: string) => {
		const customer = await newCustomer();
		const invoice = await created<Created>("/invoices", {
			customer_id: customer.id,
			collection_method: CollectionMethod.SEND_INVOICE,
			currency: Currency.KES,
			days_until_due: 7,
		});
		await created("/invoice_line_items", {
			invoice_id: invoice.id,
			price_id: priceId,
			description: "Pro plan",
			currency: Currency.KES,
			quantity: 1,
			unit_amount: PRO_GROSS,
		});
		const finalized = await created<Totals>(
			`/invoices/${invoice.id}/finalize`,
			{},
		);
		const [line] = await linesOf(invoice.id);
		return {
			subtotal: finalized.subtotal,
			tax: finalized.tax,
			total: finalized.total,
			line,
		};
	};

	const linesOf = async (invoiceId: string) =>
		(
			await app.rows<LineRow>(
				"select amount, tax_amount, unit_amount, quantity from invoice_line_items where invoice_id = ? order by amount desc",
				[stripPrefix(invoiceId)],
			)
		).map((row) => ({
			amount: Number(row.amount),
			tax_amount: Number(row.tax_amount),
			unit_amount: Number(row.unit_amount),
			quantity: Number(row.quantity),
		}));

	const sessionView = async (publicToken: string) => {
		const view = await app.request<SessionView>(
			"GET",
			`/checkout/sessions/public/${publicToken}`,
		);
		expect(view.status, JSON.stringify(view.json)).toBe(200);
		return {
			subtotal: view.json.amount_subtotal,
			tax: view.json.amount_tax,
			total: view.json.amount_total,
			unitAmounts: view.json.line_items.map((line) => line.unit_amount),
		};
	};

	const checkoutTotals = async (priceId: string) => {
		const customer = await newCustomer();
		const session = await created<{ public_token: string }>(
			"/checkout/sessions",
			{
				mode: "PAYMENT",
				customer_id: customer.id,
				success_url: "/thanks",
				cancel_url: "/cancel",
				line_items: [{ price_id: priceId, quantity: 1 }],
				checkout: { base_url: "https://duka.example.co.ke" },
			},
		);
		return sessionView(session.public_token);
	};

	const paymentLinkTotals = async (priceId: string) => {
		const { token } = await created<{ token: string }>("/payment_links", {
			line_items: [{ price_id: priceId, quantity: 1 }],
			success_url: "/thanks",
			cancel_url: "/shop",
			checkout: { base_url: "https://duka.example.co.ke" },
		});
		seq += 1;
		const session = await created<{ public_token: string }>(
			`/payment_links/public/${token}/sessions`,
			{
				email: `link-${seq}-${randomUUID().slice(0, 8)}@example.co.ke`,
				name: "Achieng Otieno",
			},
		);
		return sessionView(session.public_token);
	};

	const quoteTotals = async (priceId: string) => {
		const customer = await newCustomer();
		const identity = await created<Created>("/agents/identities", {
			name: `Shopping agent ${seq}`,
		});
		const policy = await created<Created>("/agents/policies", {
			agent_identity_id: identity.id,
			name: `Policy ${seq}`,
			limits: [{ currency: Currency.KES, max_amount: 1_000_000 }],
		});
		const quote = await created<Quote>("/agents/quotes", {
			agent_identity_id: identity.id,
			customer_id: customer.id,
			authorization_policy_id: policy.id,
			line_items: [{ price_id: priceId, quantity: 1 }],
		});
		const [line] = quote.line_items;
		return {
			net: line?.amount,
			tax: line?.tax_amount,
			total: quote.total_amount,
		};
	};

	it("a KES 1,500 inclusive price at 16% is KES 1,293.10 net, KES 206.90 VAT and KES 1,500.00 total on an invoice, a checkout session, a payment link and an agent quote", async () => {
		const price = await oneTimePrice(TaxBehavior.INCLUSIVE, PRO_GROSS);
		const split = { subtotal: PRO_NET, tax: PRO_VAT, total: PRO_GROSS };

		const invoice = await invoiceTotals(price.id);
		const checkout = await checkoutTotals(price.id);
		const link = await paymentLinkTotals(price.id);
		const quote = await quoteTotals(price.id);

		expect(price.tax_behavior).toBe(TaxBehavior.INCLUSIVE);
		expect({ invoice, checkout, link, quote }).toEqual({
			invoice: {
				...split,
				line: {
					amount: PRO_NET,
					tax_amount: PRO_VAT,
					unit_amount: PRO_GROSS,
					quantity: 1,
				},
			},
			checkout: { ...split, unitAmounts: [PRO_GROSS] },
			link: { ...split, unitAmounts: [PRO_GROSS] },
			quote: { net: PRO_NET, tax: PRO_VAT, total: PRO_GROSS },
		});
	}, 300_000);

	it("a KES 1,500 exclusive price at 16% still adds KES 240 VAT on top everywhere", async () => {
		const price = await oneTimePrice(TaxBehavior.EXCLUSIVE, PRO_GROSS);
		const split = { subtotal: PRO_GROSS, tax: 24_000, total: 174_000 };

		const invoice = await invoiceTotals(price.id);
		const checkout = await checkoutTotals(price.id);
		const link = await paymentLinkTotals(price.id);
		const quote = await quoteTotals(price.id);

		expect({ invoice, checkout, link, quote }).toEqual({
			invoice: {
				...split,
				line: {
					amount: PRO_GROSS,
					tax_amount: 24_000,
					unit_amount: PRO_GROSS,
					quantity: 1,
				},
			},
			checkout: { ...split, unitAmounts: [PRO_GROSS] },
			link: { ...split, unitAmounts: [PRO_GROSS] },
			quote: { net: PRO_GROSS, tax: 24_000, total: 174_000 },
		});
	}, 300_000);

	it("a price created without tax_behavior reads exclusive", async () => {
		const product = await taxedProduct();
		const price = await created<{ tax_behavior: string }>("/prices", {
			product_id: product.id,
			unit_amount: PRO_GROSS,
			currency: Currency.KES,
			type: Price.ONE_TIME,
		});

		expect(price.tax_behavior).toBe(TaxBehavior.EXCLUSIVE);
	}, 120_000);

	const subscribeAt = async (
		at: Date,
		priceId: string,
		extra: { discount_id?: string } = {},
	) => {
		const customer = await newCustomer();
		return runWithClock(fixedClock("inclusive", at), () =>
			app.context.internalAdapter.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: priceId, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
				...extra,
			}),
		);
	};

	const subscriptionInvoices = async (subscriptionId: string) =>
		(
			await app.rows<Totals & { discount: number }>(
				"select subtotal, discount, tax, total from invoices where subscription_id = ? order by created_at, id",
				[stripPrefix(subscriptionId)],
			)
		).map((row) => ({
			subtotal: Number(row.subtotal),
			discount: Number(row.discount),
			tax: Number(row.tax),
			total: Number(row.total),
		}));

	it("a 10% discount on the inclusive KES 1,500 plan charges KES 1,350 with VAT taken out of it", async () => {
		const discount = await tenPercentOff();
		const price = await monthlyPrice(TaxBehavior.INCLUSIVE, PRO_GROSS);

		const subscription = await subscribeAt(new Date(), price.id, {
			discount_id: discount.id,
		});
		const [invoice] = await subscriptionInvoices(subscription.id);

		expect(invoice).toEqual({
			subtotal: 131_379,
			discount: 15_000,
			tax: 18_621,
			total: 135_000,
		});
	}, 120_000);

	describe("a mid-period upgrade between inclusive plans", () => {
		const PERIOD_START = Date.parse("2031-04-01T00:00:00Z");
		const PERIOD_MS = 30 * DAY_MS;

		const upgradeAt = async (fraction: number, businessGross: number) => {
			const pro = await monthlyPrice(TaxBehavior.INCLUSIVE, PRO_GROSS);
			const business = await monthlyPrice(TaxBehavior.INCLUSIVE, businessGross);
			const subscription = await subscribeAt(new Date(PERIOD_START), pro.id);
			const changedAt = new Date(
				PERIOD_START + Math.floor(PERIOD_MS * fraction),
			);
			await runWithClock(fixedClock("inclusive", changedAt), () =>
				app.context.internalAdapter.updateSubscription(subscription.id, {
					items: [{ price_id: business.id, quantity: 1 }],
					proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
				}),
			);
			const [first, proration] = await subscriptionInvoices(subscription.id);
			const remaining = 1 - Math.floor(PERIOD_MS * fraction) / PERIOD_MS;
			return { first: first!, proration: proration!, remaining };
		};

		it("charges half the gross difference at the halfway point, with VAT taken out of it", async () => {
			const { first, proration } = await upgradeAt(0.5, BUSINESS_GROSS);
			const prorated = (BUSINESS_GROSS - PRO_GROSS) / 2;

			expect({ first, proration }).toEqual({
				first: {
					subtotal: PRO_NET,
					discount: 0,
					tax: PRO_VAT,
					total: PRO_GROSS,
				},
				proration: {
					subtotal: inclusiveNet(prorated),
					discount: 0,
					tax: prorated - inclusiveNet(prorated),
					total: prorated,
				},
			});
		}, 120_000);

		it("never charges more than the new plan's gross for the period at any change time", async () => {
			const results = [];
			for (const [fraction, businessGross] of [
				[0.013, 300_001],
				[0.271, 299_999],
				[0.5, 300_003],
				[0.777, 233_337],
				[0.999, 450_001],
			] as const) {
				const { first, proration, remaining } = await upgradeAt(
					fraction,
					businessGross,
				);
				results.push({
					fraction,
					overGross: first.total + proration.total > businessGross,
					overProratedShare:
						proration.total >
						Math.ceil((businessGross - PRO_GROSS) * remaining),
					splitAddsUp: proration.subtotal + proration.tax === proration.total,
					vatIsInclusive:
						proration.tax === proration.total - inclusiveNet(proration.total),
				});
			}

			expect(results).toEqual(
				results.map(({ fraction }) => ({
					fraction,
					overGross: false,
					overProratedShare: false,
					splitAddsUp: true,
					vatIsInclusive: true,
				})),
			);
		}, 300_000);
	});

	const draftInvoice = async () =>
		created<Created>("/invoices", {
			customer_id: (await newCustomer()).id,
			collection_method: CollectionMethod.SEND_INVOICE,
			currency: Currency.KES,
			days_until_due: 7,
		});

	const addLine = (invoiceId: string, priceId: string, unitAmount: number) =>
		created<Created>("/invoice_line_items", {
			invoice_id: invoiceId,
			price_id: priceId,
			description: "Plan",
			currency: Currency.KES,
			quantity: 1,
			unit_amount: unitAmount,
		});

	const editLine = async (itemId: string, body: JsonObject) => {
		const result = await app.request<ItemView>(
			"PUT",
			`/invoice_line_items/${itemId}`,
			body,
		);
		expect(result.status, JSON.stringify(result.json)).toBe(200);
		const { amount, discount_amount, tax_amount, quantity } = result.json;
		return { amount, discount_amount, tax_amount, quantity };
	};

	const invoiceView = async (invoiceId: string) => {
		const result = await app.request<InvoiceView>(
			"GET",
			`/invoices/${invoiceId}`,
		);
		expect(result.status, JSON.stringify(result.json)).toBe(200);
		const { subtotal, tax, total, amount_due } = result.json;
		return { subtotal, tax, total, amount_due };
	};

	it("editing an inclusive invoice item rebuilds its gross from amount plus VAT", async () => {
		const price = await oneTimePrice(TaxBehavior.INCLUSIVE, PRO_GROSS);
		const invoice = await draftInvoice();
		const item = await addLine(invoice.id, price.id, PRO_GROSS);
		const discount = await tenPercentOff();

		const discounted = await editLine(item.id, { discount_id: discount.id });
		const discountedInvoice = await invoiceView(invoice.id);
		const doubled = await editLine(item.id, { quantity: 2 });
		const doubledInvoice = await invoiceView(invoice.id);

		expect({
			discounted,
			discountedInvoice,
			doubled,
			doubledInvoice,
		}).toEqual({
			discounted: {
				amount: inclusiveNet(135_000) + 15_000,
				discount_amount: 15_000,
				tax_amount: 135_000 - inclusiveNet(135_000),
				quantity: 1,
			},
			discountedInvoice: {
				subtotal: inclusiveNet(135_000) + 15_000,
				tax: 135_000 - inclusiveNet(135_000),
				total: 135_000,
				amount_due: 135_000,
			},
			doubled: {
				amount: inclusiveNet(270_000) + 30_000,
				discount_amount: 30_000,
				tax_amount: 270_000 - inclusiveNet(270_000),
				quantity: 2,
			},
			doubledInvoice: {
				subtotal: inclusiveNet(270_000) + 30_000,
				tax: 270_000 - inclusiveNet(270_000),
				total: 270_000,
				amount_due: 270_000,
			},
		});
	}, 120_000);

	it("re-pricing a draft keeps a discounted inclusive line's VAT next to an exclusive line, and a price change re-splits the same gross", async () => {
		const inclusive = await oneTimePrice(TaxBehavior.INCLUSIVE, PRO_GROSS);
		const inclusiveAt8 = await oneTimePrice(
			TaxBehavior.INCLUSIVE,
			PRO_GROSS,
			8,
		);
		const exclusive = await oneTimePrice(TaxBehavior.EXCLUSIVE, 100_000);
		const invoice = await draftInvoice();
		const inclusiveItem = await addLine(invoice.id, inclusive.id, PRO_GROSS);
		const exclusiveItem = await addLine(invoice.id, exclusive.id, 100_000);
		const discount = await tenPercentOff();
		await editLine(inclusiveItem.id, { discount_id: discount.id });
		const inclusiveVat = 135_000 - inclusiveNet(135_000);

		const before = await invoiceView(invoice.id);
		await editLine(exclusiveItem.id, { quantity: 2 });
		const afterExclusiveEdit = await invoiceView(invoice.id);
		const rePriced = await editLine(inclusiveItem.id, {
			price_id: inclusiveAt8.id,
		});
		const afterPriceChange = await invoiceView(invoice.id);
		const finalized = await created<Totals>(
			`/invoices/${invoice.id}/finalize`,
			{},
		);

		expect({
			before,
			afterExclusiveEdit,
			rePriced,
			afterPriceChange,
			finalized: {
				subtotal: finalized.subtotal,
				tax: finalized.tax,
				total: finalized.total,
			},
		}).toEqual({
			before: {
				subtotal: inclusiveNet(135_000) + 15_000 + 100_000,
				tax: inclusiveVat + 16_000,
				total: 135_000 + 116_000,
				amount_due: 135_000 + 116_000,
			},
			afterExclusiveEdit: {
				subtotal: inclusiveNet(135_000) + 15_000 + 200_000,
				tax: inclusiveVat + 32_000,
				total: 135_000 + 232_000,
				amount_due: 135_000 + 232_000,
			},
			rePriced: {
				amount: 125_000 + 15_000,
				discount_amount: 15_000,
				tax_amount: 10_000,
				quantity: 1,
			},
			afterPriceChange: {
				subtotal: 140_000 + 200_000,
				tax: 10_000 + 32_000,
				total: 135_000 + 232_000,
				amount_due: 135_000 + 232_000,
			},
			finalized: {
				subtotal: 140_000 + 200_000,
				tax: 10_000 + 32_000,
				total: 135_000 + 232_000,
			},
		});
	}, 120_000);

	it("a full credit note on an inclusive line of quantity 2 returns its net and VAT exactly", async () => {
		const price = await oneTimePrice(TaxBehavior.INCLUSIVE, PRO_GROSS);
		const invoice = await draftInvoice();
		const item = await created<Created>("/invoice_line_items", {
			invoice_id: invoice.id,
			price_id: price.id,
			description: "Pro plan",
			currency: Currency.KES,
			quantity: 2,
			unit_amount: PRO_GROSS,
		});
		await created(`/invoices/${invoice.id}/finalize`, {});
		const gross = 2 * PRO_GROSS;

		const credit = await created<CreditNote>("/credit_notes", {
			invoice_id: invoice.id,
			lines: [{ invoice_item_id: item.id, amount: gross }],
			outcome: "REDUCE_AMOUNT_DUE",
		});
		const after = await invoiceView(invoice.id);

		expect({
			amount: credit.amount,
			tax: credit.tax,
			lines: credit.lines.map(({ amount, tax }) => ({ amount, tax })),
			amountDue: after.amount_due,
		}).toEqual({
			amount: gross,
			tax: gross - inclusiveNet(gross),
			lines: [{ amount: gross, tax: gross - inclusiveNet(gross) }],
			amountDue: 0,
		});
	}, 120_000);

	it("a mid-period downgrade between inclusive plans credits half the gross difference, with VAT taken out of it", async () => {
		const periodStart = Date.parse("2031-04-01T00:00:00Z");
		const business = await monthlyPrice(TaxBehavior.INCLUSIVE, BUSINESS_GROSS);
		const pro = await monthlyPrice(TaxBehavior.INCLUSIVE, PRO_GROSS);
		const subscription = await subscribeAt(new Date(periodStart), business.id);

		await runWithClock(
			fixedClock("inclusive", new Date(periodStart + 15 * DAY_MS)),
			() =>
				app.context.internalAdapter.updateSubscription(subscription.id, {
					items: [{ price_id: pro.id, quantity: 1 }],
					proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
				}),
		);
		const invoices = await subscriptionInvoices(subscription.id);
		const [state] = await app.rows<{ pending: number | string }>(
			"select pending_proration_adjustment as pending from subscriptions where id = ?",
			[stripPrefix(subscription.id)],
		);
		const credits = (
			await app.rows<LineRow>(
				"select l.amount, l.tax_amount, l.unit_amount, l.quantity from invoice_line_items l join invoices i on i.id = l.invoice_id where i.subscription_id = ? and l.amount < 0",
				[stripPrefix(subscription.id)],
			)
		).map((row) => ({
			amount: Number(row.amount),
			tax_amount: Number(row.tax_amount),
		}));
		const credited = (BUSINESS_GROSS - PRO_GROSS) / 2;
		const charged = BUSINESS_GROSS - credited;

		expect({ invoices, pending: Number(state?.pending), credits }).toEqual({
			invoices: [
				{
					subtotal: inclusiveNet(BUSINESS_GROSS) - inclusiveNet(credited),
					discount: 0,
					tax:
						BUSINESS_GROSS -
						inclusiveNet(BUSINESS_GROSS) -
						(credited - inclusiveNet(credited)),
					total: charged,
				},
			],
			pending: 0,
			credits: [
				{
					amount: -inclusiveNet(credited),
					tax_amount: -(credited - inclusiveNet(credited)),
				},
			],
		});
	}, 120_000);

	it("a metered line on an inclusive price bills exactly the usage gross, with VAT taken out of it", async () => {
		seq += 1;
		const key = `${seq}_${randomUUID().slice(0, 8)}`;
		const meter = await app.context.internalAdapter.createMeter(
			meterCreateSchema.parse({
				name: `Calls ${key}`,
				slug: `calls_${key}`,
				event_name: `calls.${key}`,
				aggregation: UsageAggregation.SUM,
				aggregation_property: "quantity",
				active: true,
			}),
		);
		const product = await taxedProduct();
		const price = await app.context.internalAdapter.createPrice(
			priceCreateSchema.parse({
				product_id: product.id,
				meter_id: meter.id,
				unit_amount: 333,
				currency: Currency.KES,
				type: Price.METERED,
				pricing_model: Model.PER_UNIT,
				usage_aggregation: UsageAggregation.SUM,
				billing_interval: "MONTH",
				billing_interval_count: 1,
				tax_behavior: TaxBehavior.INCLUSIVE,
			}),
		);
		const customer = await app.context.internalAdapter.createCustomer({
			email: `metered-${key}@example.co.ke`,
			first_name: "Njeri",
			phone_number: `+2547${String(40_000_000 + seq).slice(-8)}`,
			external_id: `user_${key}`,
		});
		const subscription = await app.context.internalAdapter.createSubscription({
			customer_id: customer.id,
			items: [{ price_id: price.id, quantity: 1 }],
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 7,
			cancel_at_period_end: false,
		});
		const period = {
			start: new Date(Date.now() - 30 * DAY_MS),
			end: new Date(Date.now() - 60_000),
		};
		const setPeriod = (start: Date, end: Date) =>
			app.rows(
				"update subscriptions set current_period_start = ?, current_period_end = ?, billing_cycle_anchor = least(billing_cycle_anchor, ?) where id = ?",
				[start, end, start, stripPrefix(subscription.id)],
			);
		await setPeriod(period.start, period.end);
		const timestamp = new Date(Date.now() - 3_600_000);
		await app.context.internalAdapter.createUsageEvent({
			...usageEventCreateSchema.parse({
				external_customer_id: customer.external_id!,
				event_name: meter.event_name,
				properties: { quantity: 7 },
				idempotency_key: `usage-${randomUUID()}`,
				timestamp,
			}),
			timestamp,
		});
		await setPeriod(period.end, new Date(period.end.getTime() + 30 * DAY_MS));

		const renewal = await app.context.internalAdapter.createRenewalInvoice(
			subscription.id,
			period,
		);
		const lines = await linesOf(renewal!.id);

		expect({
			totals: {
				subtotal: renewal!.subtotal,
				tax: renewal!.tax,
				total: renewal!.total,
			},
			lines,
		}).toEqual({
			totals: { subtotal: 2_009, tax: 322, total: 2_331 },
			lines: [
				{ amount: 2_009, tax_amount: 322, unit_amount: 333, quantity: 7 },
			],
		});
	}, 120_000);
});

describeLive.each(DIALECTS)(
	"VAT-inclusive prices with a calculateLineTax plugin on %s",
	(dialect) => {
		let app: BillingApp;
		const seen: string[] = [];
		const plugin = defineSenlyPlugin({
			id: "flat-line-tax",
			calculateLineTax: ({ amount, taxBehavior }) => {
				seen.push(taxBehavior);
				return taxBehavior === TaxBehavior.INCLUSIVE
					? { amount: amount - 20_000, taxAmount: 20_000 }
					: { amount, taxAmount: 10_000 };
			},
		});

		beforeAll(async () => {
			app = await startBillingApp(dialect, [plugin]);
		}, 600_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const created = async <T>(path: string, body: JsonObject): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect([200, 201], `${path}: ${JSON.stringify(result.json)}`).toContain(
				result.status,
			);
			return result.json;
		};

		const totalsFor = async (taxBehavior: TaxBehavior) => {
			const key = randomUUID().slice(0, 8);
			const product = await created<Created>("/products", {
				name: `Pro ${key}`,
				type: Product.SERVICE,
				tax: 16,
			});
			const price = await created<Created>("/prices", {
				product_id: product.id,
				unit_amount: PRO_GROSS,
				currency: Currency.KES,
				type: Price.ONE_TIME,
				tax_behavior: taxBehavior,
			});
			const customer = await created<Created>("/customers", {
				email: `plugin-${key}@example.co.ke`,
				first_name: "Achieng",
				phone_number: `+2547${String(Date.now()).slice(-8)}`,
			});
			const invoice = await created<Created>("/invoices", {
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
				currency: Currency.KES,
				days_until_due: 7,
			});
			await created("/invoice_line_items", {
				invoice_id: invoice.id,
				price_id: price.id,
				description: "Pro plan",
				currency: Currency.KES,
				quantity: 1,
				unit_amount: PRO_GROSS,
			});
			const finalized = await created<Totals>(
				`/invoices/${invoice.id}/finalize`,
				{},
			);
			const session = await created<{ public_token: string }>(
				"/checkout/sessions",
				{
					mode: "PAYMENT",
					customer_id: customer.id,
					success_url: "/thanks",
					cancel_url: "/cancel",
					line_items: [{ price_id: price.id, quantity: 1 }],
					checkout: { base_url: "https://duka.example.co.ke" },
				},
			);
			const view = await app.request<SessionView>(
				"GET",
				`/checkout/sessions/public/${session.public_token}`,
			);
			return {
				invoice: {
					subtotal: finalized.subtotal,
					tax: finalized.tax,
					total: finalized.total,
				},
				checkout: {
					subtotal: view.json.amount_subtotal,
					tax: view.json.amount_tax,
					total: view.json.amount_total,
				},
			};
		};

		it("receives each price's tax_behavior and its result is used unchanged", async () => {
			const inclusive = await totalsFor(TaxBehavior.INCLUSIVE);
			const inclusiveSeen = new Set(seen.splice(0));
			const exclusive = await totalsFor(TaxBehavior.EXCLUSIVE);
			const exclusiveSeen = new Set(seen.splice(0));

			const inclusiveSplit = { subtotal: 130_000, tax: 20_000, total: 150_000 };
			const exclusiveSplit = { subtotal: 150_000, tax: 10_000, total: 160_000 };
			expect({ inclusive, inclusiveSeen, exclusive, exclusiveSeen }).toEqual({
				inclusive: { invoice: inclusiveSplit, checkout: inclusiveSplit },
				inclusiveSeen: new Set([TaxBehavior.INCLUSIVE]),
				exclusive: { invoice: exclusiveSplit, checkout: exclusiveSplit },
				exclusiveSeen: new Set([TaxBehavior.EXCLUSIVE]),
			});
		}, 300_000);
	},
);
