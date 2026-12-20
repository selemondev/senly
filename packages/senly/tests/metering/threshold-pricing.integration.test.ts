import { randomUUID } from "node:crypto";

import {
	CollectionMethod,
	Currency,
	Model,
	Price,
	Product,
	UsageAggregation,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runWithTransaction } from "@/core/context";
import { runWithClock } from "@/core/context/clock";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { stripPrefix } from "@/core/db/utils";
import {
	discountCreateRequestSchema,
	meterCreateSchema,
	priceCreateSchema,
	productCreateRequestSchema,
	subscriptionUpdateRequestSchema,
	usageEventCreateSchema,
} from "@/core/schemas";
import type {
	InternalAdapter,
	SubscriptionCreateInput,
} from "@/core/types/context";

import {
	type BillingApp,
	billingAppUnavailable,
	DIALECTS,
	startBillingApp,
} from "../discounts/billing-app";
import { DAY_MS, HOUR_MS } from "./kit";

const describeLive =
	billingAppUnavailable() === null ? describe : describe.skip;
const unsupported = "BILLING_THRESHOLDS_NOT_SUPPORTED";
const allocationKey = "_senly_threshold_discount_amounts";
const unsupportedBody = { error: { code: unsupported } };

const onDay = <T>(start: number, day: number, task: () => Promise<T>) =>
	runWithClock(
		{ testClockId: null, now: () => new Date(start * 1000 + day * DAY_MS) },
		task,
	);

describeLive.each(DIALECTS)("metered threshold pricing on %s", (dialect) => {
	let app: BillingApp;
	let engine: InternalAdapter;
	let phone = 254715000000;

	beforeAll(async () => {
		app = await startBillingApp(dialect);
		engine = createInternalAdapter(app.context.adapter, {
			discountStacking: { maxStacked: 3, stacking: "add" },
			calculateLineTax: ({ currency, amount }) => ({
				amount,
				taxAmount: currency === Currency.USD ? Math.floor(amount / 10) : 0,
			}),
		});
	}, 240_000);

	afterAll(async () => {
		await app?.teardown();
	}, 120_000);

	const newCustomer = async () => {
		const externalId = randomUUID();
		const customer = await engine.createCustomer({
			email: `threshold-${externalId}@example.com`,
			first_name: "Wangari",
			phone_number: String(++phone),
			external_id: externalId,
		});
		return { id: customer.id, externalId };
	};

	const newPrice = async (
		terms: {
			base?: number;
			usd?: number | null;
			volume?: boolean;
			aggregation?: UsageAggregation;
		} = {},
	) => {
		const key = randomUUID().slice(0, 8);
		const product = await engine.createProduct(
			productCreateRequestSchema.parse({
				name: `Calls ${key}`,
				type: Product.SERVICE,
			}),
		);
		const aggregation = terms.aggregation ?? UsageAggregation.SUM;
		const meter = await engine.createMeter(
			meterCreateSchema.parse({
				name: `Calls ${key}`,
				slug: `calls_${key}`,
				event_name: `calls.${key}`,
				aggregation,
				aggregation_property: "quantity",
				active: true,
			}),
		);
		const price = await engine.createPrice(
			priceCreateSchema.parse({
				product_id: product.id,
				meter_id: meter.id,
				type: Price.METERED,
				pricing_model: terms.volume ? Model.VOLUME : Model.PER_UNIT,
				usage_aggregation: aggregation,
				billing_interval: "MONTH",
				billing_interval_count: 1,
				currency: Currency.KES,
				unit_amount: terms.volume ? undefined : 100,
				billing_thresholds: terms.base && { amount_gte: terms.base },
				currency_options:
					terms.usd === undefined
						? undefined
						: {
								USD: {
									unit_amount: 100,
									billing_thresholds:
										terms.usd === null ? null : { amount_gte: terms.usd },
								},
							},
			}),
		);
		if (terms.volume) {
			await engine.createPriceTiers(price.id, [
				{ up_to: 100, unit_amount: 100, flat_amount: 0 },
				{ up_to: null, unit_amount: 50, flat_amount: 0 },
			]);
		}
		return { id: price.id, event: meter.event_name };
	};

	const subscribe = (
		customerId: string,
		prices: string[],
		terms: Partial<
			Pick<
				SubscriptionCreateInput,
				"currency" | "discounts" | "billing_thresholds"
			>
		> = {},
	) =>
		engine.createSubscription({
			customer_id: customerId,
			items: prices.map((price_id) => ({ price_id, quantity: 1 })),
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 7,
			cancel_at_period_end: false,
			...terms,
		});

	const record = async (
		externalId: string,
		event: string,
		start: number,
		quantity: number,
		day = 1,
	) =>
		onDay(start, day, () =>
			engine.createUsageEvent({
				...usageEventCreateSchema.parse({
					external_customer_id: externalId,
					event_name: event,
					properties: { quantity },
					idempotency_key: randomUUID(),
				}),
				timestamp: new Date(start * 1000 + day * DAY_MS - HOUR_MS),
			}),
		);

	const renew = async (id: string) => {
		const period = await engine.advanceSubscriptionPeriod(id);
		if (!period) throw new Error("The subscription did not advance");
		const invoice = await onDay(period.current_period_start, 0, () =>
			engine.createRenewalInvoice(id, period.ended_period),
		);
		return { invoice, start: period.current_period_start };
	};

	const fixed = (amount: number) =>
		engine.createDiscount(
			discountCreateRequestSchema.parse({
				code: `FIX${randomUUID().slice(0, 8).toUpperCase()}`,
				type: "FIXED_AMOUNT",
				amount_off: amount,
				currency: Currency.KES,
				duration: "FOREVER",
			}),
		);

	const percentage = (value: number) =>
		engine.createDiscount(
			discountCreateRequestSchema.parse({
				code: `PCT${randomUUID().slice(0, 8).toUpperCase()}`,
				type: "PERCENTAGE",
				percent_off: value,
				duration: "FOREVER",
			}),
		);

	it("taxes renewal usage and subsequent line edits in the option currency", async () => {
		const customer = await newCustomer();
		const price = await newPrice({ usd: null });
		const sub = await subscribe(customer.id, [price.id], {
			currency: Currency.USD,
		});
		await record(
			customer.externalId,
			price.event,
			sub.current_period_start,
			80,
		);
		const { invoice } = await renew(sub.id);
		expect(invoice).toMatchObject({
			currency: Currency.USD,
			subtotal: 8_000,
			tax: 800,
			total: 8_800,
		});
		const line = invoice?.lines[0];
		if (!invoice || !line) throw new Error("Expected a metered invoice");
		const edited = await engine.updateInvoiceItem(line.id, { quantity: 81 });
		expect(edited).toMatchObject({
			currency: Currency.USD,
			amount: 8_100,
			tax_amount: 810,
		});
		const inserted = await engine.createInvoiceItem({
			invoice_id: invoice.id,
			price_id: price.id,
			currency: Currency.USD,
			description: "Extra requests",
			quantity: 2,
			unit_amount: 100,
		});
		expect(inserted).toMatchObject({
			currency: Currency.USD,
			amount: 200,
			tax_amount: 20,
		});
	});

	it("uses the USD threshold for both candidate selection and early invoicing", async () => {
		const customer = await newCustomer();
		const priced = await newPrice({ base: 800_000, usd: 8_000 });
		const optionOnly = await newPrice({ usd: 8_000 });
		const baseOnly = await newPrice({ base: 8_000, usd: null });
		const overridden = await newPrice({ usd: 8_000 });
		const usd = { currency: Currency.USD };
		const sub = await subscribe(customer.id, [priced.id], usd);
		const candidate = await subscribe(customer.id, [optionOnly.id], usd);
		const excluded = await subscribe(customer.id, [baseOnly.id], usd);
		const override = await subscribe(customer.id, [overridden.id], {
			...usd,
			billing_thresholds: { amount_gte: 9_000 },
		});
		expect(
			(await engine.findThresholdBilledSubscriptionIds(customer.id)).sort(),
		).toEqual([sub.id, candidate.id, override.id].map(stripPrefix).sort());
		for (const [subscription, price] of [
			[sub, priced],
			[candidate, optionOnly],
			[excluded, baseOnly],
			[override, overridden],
		] as const) {
			const start = subscription.current_period_start;
			await record(customer.externalId, price.event, start, 80);
			const invoice = await onDay(start, 1, () =>
				engine.createThresholdInvoice(subscription.id),
			);
			if (subscription === excluded || subscription === override) {
				expect(invoice).toBeNull();
			} else {
				expect(invoice).toMatchObject({
					currency: Currency.USD,
					subtotal: 8_000,
					tax: 800,
				});
			}
		}
	});

	it("checks unsupported aggregations against only the selected currency", async () => {
		const customer = await newCustomer();
		const priced = await newPrice({ usd: 8_000 });
		const minimum = await newPrice({
			aggregation: UsageAggregation.MIN,
			usd: null,
		});
		const items = [priced.id, minimum.id];
		await expect(
			subscribe(customer.id, items, { currency: Currency.USD }),
		).rejects.toMatchObject({
			errorCode: unsupported,
		});
		expect((await subscribe(customer.id, items)).currency).toBe(Currency.KES);
	});

	it("rejects future volume pricing when early billing is already enabled", async () => {
		const customer = await newCustomer();
		const priced = await newPrice();
		const volume = await newPrice({ volume: true });
		const terms = { billing_thresholds: { amount_gte: 8_000 } };
		const target = { items: [{ price_id: volume.id }] };
		const inline = await app.request("POST", "/subscriptions", {
			customer_id: customer.id,
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 7,
			...terms,
			phases: [{ iterations: 1, items: [{ price_id: priced.id }] }, target],
		});
		expect(inline.status, JSON.stringify(inline.json)).toBe(400);
		expect(inline.json).toMatchObject(unsupportedBody);
		const sub = await subscribe(customer.id, [priced.id], terms);
		const creation = await app.request("POST", "/subscription_schedules", {
			subscription_id: sub.id,
			phases: [target],
		});
		expect(creation.status, JSON.stringify(creation.json)).toBe(400);
		expect(creation.json).toMatchObject(unsupportedBody);
		expect(await engine.findPendingSubscriptionSchedule(sub.id)).toBeNull();
	});

	it("checks each phase separately and fails safely if terms change before application", async () => {
		const customer = await newCustomer();
		const current = await newPrice();
		const volume = await newPrice({ volume: true });
		const priced = await newPrice({ base: 8_000 });
		const sub = await subscribe(customer.id, [current.id]);
		const creation = await app.request<{ id: string; next_phase_at: number }>(
			"POST",
			"/subscription_schedules",
			{
				subscription_id: sub.id,
				phases: [
					{ iterations: 1, items: [{ price_id: volume.id }] },
					{ items: [{ price_id: priced.id }] },
				],
			},
		);
		expect(creation.status, JSON.stringify(creation.json)).toBe(201);
		const edit = await app.request(
			"PUT",
			`/subscription_schedules/${creation.json.id}`,
			{
				phases: [{ items: [{ price_id: priced.id }, { price_id: volume.id }] }],
			},
		);
		expect(edit.status, JSON.stringify(edit.json)).toBe(400);
		expect(edit.json).toMatchObject(unsupportedBody);
		await engine.updateSubscription(
			sub.id,
			subscriptionUpdateRequestSchema.parse({
				billing_thresholds: { amount_gte: 8_000 },
			}),
		);
		const boundary = new Date(creation.json.next_phase_at * 1000);
		const result = await runWithTransaction(app.context.adapter, () =>
			engine.applyDueSubscriptionSchedule(sub.id, boundary),
		);
		expect(result).toMatchObject({
			outcome: "failed",
			schedule: { status: "FAILED", last_error: { code: unsupported } },
		});
		const after = await engine.findSubscriptionById(sub.id);
		expect(after?.items.map((item) => item.price.id)).toEqual([current.id]);
	});

	it("leaves volume usage from a delayed phase change for renewal and bills the new meter early", async () => {
		const customer = await newCustomer();
		const old = await newPrice({ volume: true });
		const active = await newPrice({ base: 8_000 });
		const sub = await subscribe(customer.id, [old.id]);
		await runWithTransaction(app.context.adapter, () =>
			engine.createSubscriptionSchedule({
				subscription_id: sub.id,
				customer_id: customer.id,
				phases: [
					{ iterations: null, items: [{ price_id: active.id, quantity: 1 }] },
				],
			}),
		);
		const start = sub.current_period_end;
		await record(customer.externalId, old.event, start, 4);
		await onDay(start, 1, () =>
			runWithTransaction(app.context.adapter, async () => {
				const period = await engine.advanceSubscriptionPeriod(sub.id);
				if (!period) throw new Error("The subscription did not advance");
				const transition = await engine.applyDueSubscriptionSchedule(
					sub.id,
					period.ended_period.end,
				);
				expect(transition?.outcome).toBe("completed");
				const prior = await engine.createRenewalInvoice(sub.id, {
					...period.ended_period,
					usageItems: transition?.usageItems ?? undefined,
				});
				expect(prior?.total).toBe(0);
			}),
		);
		await record(customer.externalId, active.event, start, 80, 2);
		const early = await onDay(start, 2, () =>
			engine.createThresholdInvoice(sub.id),
		);
		expect(early).toMatchObject({ currency: Currency.KES, total: 8_000 });
		expect(early?.lines.map((line) => line.price_id)).toEqual([active.id]);
		const { invoice } = await renew(sub.id);
		expect(invoice).toMatchObject({ currency: Currency.KES, total: 400 });
		expect(
			invoice?.lines.find((line) => line.price_id === old.id)?.amount,
		).toBe(400);
	});

	it("counts each stacked discount once per period, including after a line metadata edit", async () => {
		const customer = await newCustomer();
		const price = await newPrice({ base: 8_000 });
		const first = await fixed(100);
		const second = await fixed(200);
		const sub = await subscribe(customer.id, [price.id], {
			discounts: [{ discount_id: first.id }, { discount_id: second.id }],
		});
		let start = sub.current_period_start;
		const invoices: string[] = [];
		for (let period = 0; period < 2; period += 1) {
			await record(customer.externalId, price.event, start, 80);
			const early = await onDay(start, 1, () =>
				engine.createThresholdInvoice(sub.id),
			);
			expect(early).toMatchObject({
				currency: Currency.KES,
				subtotal: 8_000,
				discount: 300,
				total: 7_700,
			});
			if (!early) throw new Error("Expected an early invoice");
			invoices.push(early.id);
			expect(early.lines[0]?.metadata).not.toHaveProperty(allocationKey);
			const [line] = await engine.findInvoiceItemsByInvoice(early.id);
			if (!line) throw new Error("Expected a metered line");
			expect(line.metadata).not.toHaveProperty(allocationKey);
			const updated = await engine.updateInvoiceItem(line.id, {
				metadata: {
					note: "billable",
					metered_usage: 1,
					[allocationKey]: {
						amounts: [
							{ discount_id: stripPrefix(first.id), amount: 200 },
							{ discount_id: stripPrefix(second.id), amount: 100 },
						],
					},
				},
			});
			expect(updated.metadata).toMatchObject({
				note: "billable",
				metered_usage: 80,
			});
			expect(updated.metadata).not.toHaveProperty(allocationKey);
			await record(customer.externalId, price.event, start, 30, 2);
			const renewal = await renew(sub.id);
			expect(renewal.invoice).toMatchObject({
				currency: Currency.KES,
				subtotal: 3_000,
				discount: 0,
				total: 3_000,
			});
			start = renewal.start;
		}
		for (const [index, id] of invoices.entries()) {
			expect((await engine.voidInvoice(id))?.status).toBe("VOID");
			expect(
				await engine.countDiscountRedemptions(second.id, customer.id),
			).toBe(1 - index);
		}
	});

	it("uses only the recalculated discount when the new total matches a former split", async () => {
		const customer = await newCustomer();
		const price = await newPrice({ base: 400 });
		const first = await percentage(25);
		const second = await fixed(200);
		const sub = await subscribe(customer.id, [price.id], {
			discounts: [{ discount_id: first.id }, { discount_id: second.id }],
		});
		const start = sub.current_period_start;
		await record(customer.externalId, price.event, start, 4);
		const early = await onDay(start, 1, () =>
			engine.createThresholdInvoice(sub.id),
		);
		expect(early?.discount).toBe(300);
		const line = early?.lines[0];
		if (!line) throw new Error("Expected an early invoice line");
		const edited = await engine.updateInvoiceItem(line.id, { quantity: 12 });
		expect(edited).toMatchObject({
			discount_id: first.id,
			amount: 1_200,
			discount_amount: 300,
		});
		expect(edited.metadata).not.toHaveProperty(allocationKey);
		await record(customer.externalId, price.event, start, 20, 2);
		expect((await renew(sub.id)).invoice).toMatchObject({
			currency: Currency.KES,
			subtotal: 2_000,
			discount: 700,
			total: 1_300,
		});
	});

	it("keeps a second percentage discount redeemed while the metered renewal is live", async () => {
		const customer = await newCustomer();
		const price = await newPrice({ base: 400 });
		const first = await percentage(25);
		const second = await percentage(20);
		const sub = await subscribe(customer.id, [price.id], {
			discounts: [{ discount_id: first.id }, { discount_id: second.id }],
		});
		const start = sub.current_period_start;
		await record(customer.externalId, price.event, start, 4);
		const early = await onDay(start, 1, () =>
			engine.createThresholdInvoice(sub.id),
		);
		await record(customer.externalId, price.event, start, 20, 2);
		const { invoice } = await renew(sub.id);
		if (!early || !invoice) throw new Error("Expected both usage invoices");
		expect(early.discount).toBe(160);
		expect(invoice.discount).toBe(800);
		expect(invoice.lines[0]?.metadata).not.toHaveProperty(allocationKey);
		await engine.voidInvoice(early.id);
		expect(await engine.countDiscountRedemptions(second.id, customer.id)).toBe(
			1,
		);
		await engine.voidInvoice(invoice.id);
		expect(await engine.countDiscountRedemptions(second.id, customer.id)).toBe(
			0,
		);
	});

	it("keeps the licensed renewal split separate from merchant metadata with a matching key", async () => {
		const customer = await newCustomer();
		const product = await engine.createProduct(
			productCreateRequestSchema.parse({
				name: `Plan ${randomUUID()}`,
				type: Product.SERVICE,
			}),
		);
		const price = await engine.createPrice(
			priceCreateSchema.parse({
				product_id: product.id,
				type: Price.RECURRING,
				unit_amount: 2_000,
				currency: Currency.KES,
				billing_interval: "MONTH",
				billing_interval_count: 1,
			}),
		);
		const first = await percentage(25);
		const second = await percentage(20);
		const sub = await subscribe(customer.id, [price.id], {
			discounts: [{ discount_id: first.id }, { discount_id: second.id }],
		});
		const [initial] = (
			await engine.listInvoices(1, undefined, undefined, {
				subscription_id: sub.id,
			})
		).data;
		const { invoice } = await renew(sub.id);
		const line = invoice?.lines[0];
		if (!initial || !invoice || !line)
			throw new Error("Expected both licensed invoices");
		expect(initial.discount).toBe(800);
		expect(invoice.discount).toBe(800);
		expect(line.metadata).toEqual({});
		const metadata = {
			note: "team subscription",
			[allocationKey]: {
				amounts: [
					{ discount_id: stripPrefix(first.id), amount: 100 },
					{ discount_id: randomUUID(), amount: 700 },
				],
			},
		};
		expect(
			(await engine.updateInvoiceItem(line.id, { metadata })).metadata,
		).toEqual(metadata);
		expect(
			(await engine.findInvoiceById(invoice.id))?.lines[0]?.metadata,
		).toEqual(metadata);
		await engine.voidInvoice(initial.id);
		expect(await engine.countDiscountRedemptions(second.id, customer.id)).toBe(
			1,
		);
		await engine.voidInvoice(invoice.id);
		expect(await engine.countDiscountRedemptions(second.id, customer.id)).toBe(
			0,
		);
	});

	it("ignores allocations supplied on manual lines when deciding which redemptions remain", async () => {
		const customer = await newCustomer();
		const price = await newPrice({ base: 400 });
		const first = await percentage(25);
		const second = await percentage(20);
		const sub = await subscribe(customer.id, [price.id], {
			discounts: [{ discount_id: first.id }, { discount_id: second.id }],
		});
		const start = sub.current_period_start;
		await record(customer.externalId, price.event, start, 4);
		const early = await onDay(start, 1, () =>
			engine.createThresholdInvoice(sub.id),
		);
		await record(customer.externalId, price.event, start, 20, 2);
		const { invoice } = await renew(sub.id);
		const line = invoice?.lines[0];
		if (!early || !invoice || !line) throw new Error("Expected usage invoices");
		await engine.updateInvoiceItem(line.id, { quantity: 12 });
		const metadata = {
			[allocationKey]: {
				amounts: [
					{ discount_id: stripPrefix(first.id), amount: 50 },
					{ discount_id: stripPrefix(second.id), amount: 50 },
				],
			},
		};
		const manual = await engine.createInvoiceItem({
			invoice_id: invoice.id,
			description: "Additional service",
			quantity: 1,
			unit_amount: 400,
			price_id: price.id,
			currency: Currency.KES,
			discount_id: first.id,
			metadata,
		});
		expect(manual.metadata).toEqual(metadata);
		expect(manual.discount_amount).toBe(100);
		await engine.voidInvoice(early.id);
		expect(await engine.countDiscountRedemptions(second.id, customer.id)).toBe(
			0,
		);
	});

	it("allows only the unused portion of a fixed discount at renewal", async () => {
		const customer = await newCustomer();
		const price = await newPrice({ base: 200 });
		const sub = await subscribe(customer.id, [price.id], {
			discounts: [
				{ discount_id: (await fixed(100)).id },
				{ discount_id: (await fixed(200)).id },
			],
		});
		const start = sub.current_period_start;
		await record(customer.externalId, price.event, start, 2);
		const early = await onDay(start, 1, () =>
			engine.createThresholdInvoice(sub.id),
		);
		expect(early?.discount).toBe(200);
		await record(customer.externalId, price.event, start, 20, 2);
		expect((await renew(sub.id)).invoice).toMatchObject({
			currency: Currency.KES,
			discount: 100,
			total: 1_900,
		});
	});

	it("attributes a line to the discount that actually contributed after rounding", async () => {
		const customer = await newCustomer();
		const large = await newPrice({ base: 8_000 });
		const small = await newPrice();
		const first = await fixed(1);
		const second = await fixed(100);
		const sub = await subscribe(customer.id, [large.id, small.id], {
			discounts: [{ discount_id: first.id }, { discount_id: second.id }],
		});
		const start = sub.current_period_start;
		await record(customer.externalId, large.event, start, 100);
		await record(customer.externalId, small.event, start, 1);
		const early = await onDay(start, 1, () =>
			engine.createThresholdInvoice(sub.id),
		);
		if (!early) throw new Error("Expected an early invoice");
		const lines = await engine.findInvoiceItemsByInvoice(early.id);
		expect(lines.find((line) => line.price_id === small.id)).toMatchObject({
			discount_id: second.id,
			discount_amount: 1,
		});
		const metadata = { [allocationKey]: "merchant data" };
		const manual = await engine.createInvoiceItem({
			invoice_id: early.id,
			description: "Additional service",
			quantity: 1,
			unit_amount: 100,
			currency: Currency.KES,
			metadata,
		});
		expect(manual.metadata).toEqual(metadata);
		const replacement = { [allocationKey]: "updated" };
		expect(
			(await engine.updateInvoiceItem(manual.id, { metadata: replacement }))
				.metadata,
		).toEqual(replacement);
	});
});
