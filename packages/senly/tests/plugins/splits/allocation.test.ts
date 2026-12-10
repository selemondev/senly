import {
	Currency,
	DEFAULT_CURRENCY,
	InvoiceStatus,
	PaymentIntentStatus,
	RefundReason,
	RefundStatus,
} from "@senly/shared";
import { describe, expect, it } from "vitest";
import * as z from "zod";

import { fixedClock, runWithClock } from "@/core/context/clock";
import {
	allocatePaymentSplits,
	applyRefundSplits,
	releasePendingSplit,
	SPLIT_JOB_INITIATE_INSTANT_PAYOUT,
	SPLIT_JOB_RELEASE_PENDING,
} from "@/core/plugins/splits/allocation";
import { computeSplitBalance } from "@/core/plugins/splits/math";
import {
	appendLedgerEntry,
	archiveRule,
	createRecipient,
	createRule,
	findAllLedgerEntriesByRecipient,
	findAllSplitPayoutsByRecipient,
	findLedgerEntriesByPaymentIntent,
	setRecipientStatus,
} from "@/core/plugins/splits/store";
import {
	type ResolvedSplitsOptions,
	resolveSplitsOptions,
} from "@/core/plugins/splits/types";
import type {
	SenlyPluginContext,
	SenlyPluginEventData,
	SenlyPluginEventEmitOptions,
	SenlyRefundHookEvent,
} from "@/core/plugins/types";
import type {
	CheckoutSessionResponse,
	EventResponse,
	InvoiceItemsResponse,
	InvoiceResponse,
	PaymentIntentResponse,
	PriceResponse,
	RefundResponse,
} from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter, Where } from "@/core/types/db/adapter";
import type { JsonValue } from "@/core/utils/metadata";
import { partialFake } from "@/test-support/partial-fake";

type TestCell = JsonValue | Date | undefined;
type TestRow = Record<string, TestCell>;

interface UniqueConstraintDef {
	name: string;
	field: string;
}

const uniqueConstraintsFor = (
	model: string,
): readonly UniqueConstraintDef[] => {
	switch (model) {
		case "split_recipients":
			return [
				{ name: "split_recipients_external_id_unique", field: "external_id" },
			];
		case "split_rules":
			return [
				{
					name: "split_rules_active_scope_key_unique",
					field: "active_scope_key",
				},
			];
		case "split_ledger_entries":
			return [
				{
					name: "split_ledger_entries_idempotency_key_unique",
					field: "idempotency_key",
				},
			];
		case "split_payouts":
			return [
				{
					name: "split_payouts_idempotency_key_unique",
					field: "idempotency_key",
				},
			];
		default:
			return [];
	}
};

const stringSchema = z.string();
const numberOrBooleanSchema = z.union([z.number(), z.boolean()]);

const comparableValue = (
	value: TestCell | Where["value"],
): number | string | boolean | null => {
	if (value === null || value === undefined) return null;
	if (value instanceof Date) return value.getTime();
	const str = stringSchema.safeParse(value);
	if (str.success) {
		if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(str.data)) {
			const parsed = Date.parse(str.data);
			if (!Number.isNaN(parsed)) return parsed;
		}
		return str.data;
	}
	const primitive = numberOrBooleanSchema.safeParse(value);
	if (primitive.success) return primitive.data;
	return String(value);
};

const matchCondition = (row: TestRow, condition: Where): boolean => {
	const raw = row[condition.field] ?? null;
	const operator = condition.operator ?? "eq";
	const target = condition.value;

	if (operator === "eq") {
		if (target === null) return raw === null;
		return comparableValue(raw) === comparableValue(target);
	}
	if (operator === "ne") {
		if (target === null) return raw !== null;
		return comparableValue(raw) !== comparableValue(target);
	}
	if (operator === "in") {
		if (!Array.isArray(target)) return false;
		const left = comparableValue(raw);
		return target.some((item) => comparableValue(item) === left);
	}
	if (operator === "not_in") {
		if (!Array.isArray(target)) return true;
		const left = comparableValue(raw);
		return !target.some((item) => comparableValue(item) === left);
	}
	const left = comparableValue(raw);
	const right = comparableValue(target);
	if (left === null || right === null) return false;
	if (operator === "lt") return left < right;
	if (operator === "lte") return left <= right;
	if (operator === "gt") return left > right;
	if (operator === "gte") return left >= right;
	return false;
};

const matchesWhere = (row: TestRow, where?: Where[]): boolean => {
	if (!where || where.length === 0) return true;
	const andGroup = where.filter((w) => w.connector !== "OR");
	const orGroup = where.filter((w) => w.connector === "OR");
	const andMatch = andGroup.every((w) => matchCondition(row, w));
	const orMatch =
		orGroup.length === 0 || orGroup.some((w) => matchCondition(row, w));
	return andMatch && orMatch;
};

const testRowSchema = z.record(
	z.string(),
	z.custom<TestCell>(() => true),
);

interface RecordedEvent {
	name: string;
	data: SenlyPluginEventData;
	options?: SenlyPluginEventEmitOptions;
}

interface RecordedJob {
	name: string;
	payload: unknown;
	options?: { delay?: number; jobId?: string };
}

const createHarness = (initialNow = new Date("2026-12-10T10:00:00.000Z")) => {
	const tables = new Map<string, TestRow[]>();
	let currentNow = initialNow;

	const paymentIntents = new Map<string, PaymentIntentResponse>();
	const checkoutSessionsByPi = new Map<string, CheckoutSessionResponse>();
	const invoices = new Map<string, InvoiceResponse>();
	const invoiceItemsByInvoice = new Map<string, InvoiceItemsResponse[]>();
	const prices = new Map<string, PriceResponse>();

	const emittedEvents: RecordedEvent[] = [];
	const enqueuedJobs: RecordedJob[] = [];

	const tableOf = (model: string): TestRow[] => {
		let rows = tables.get(model);
		if (!rows) {
			rows = [];
			tables.set(model, rows);
		}
		return rows;
	};

	const checkUnique = (
		model: string,
		candidate: TestRow,
		skipRow?: TestRow,
	): void => {
		const constraints = uniqueConstraintsFor(model);
		const rows = tableOf(model);
		for (const constraint of constraints) {
			const val = candidate[constraint.field];
			if (val === null || val === undefined) continue;
			const collides = rows.some(
				(existing) =>
					existing !== skipRow && existing[constraint.field] === val,
			);
			if (collides) {
				const error = Object.assign(
					new Error(
						`duplicate key value violates unique constraint "${constraint.name}"`,
					),
					{ code: "23505", constraint: constraint.name },
				);
				throw error;
			}
		}
	};

	const adapter = partialFake<DBAdapter>({
		id: "in-memory-splits-allocation-test",
		now: async () => new Date(currentNow.getTime()),
		create: async ({ model, data }) => {
			const row = { ...testRowSchema.parse(data) };
			checkUnique(model, row);
			tableOf(model).push(row);
			// SAFETY: in-memory test adapter returns the stored row for the caller's plugin model.
			return { ...row } as never;
		},
		findOne: async ({ model, where }) => {
			const found = tableOf(model).find((row) => matchesWhere(row, where));
			// SAFETY: in-memory test adapter returns the stored row or null for the caller's plugin model.
			return (found ? { ...found } : null) as never;
		},
		findMany: async ({ model, where, limit, offset, sortBy }) => {
			const matched: TestRow[] = [];
			for (const row of tableOf(model)) {
				if (matchesWhere(row, where)) {
					matched.push({ ...row });
				}
			}
			let rows = matched;
			if (sortBy) {
				const dir = sortBy.direction === "desc" ? -1 : 1;
				rows.sort((a, b) => {
					const av = comparableValue(a[sortBy.field]);
					const bv = comparableValue(b[sortBy.field]);
					if (av !== bv) {
						if (av === null) return -1 * dir;
						if (bv === null) return 1 * dir;
						return av < bv ? -1 * dir : 1 * dir;
					}
					const aid = comparableValue(a.id);
					const bid = comparableValue(b.id);
					if (aid === bid) return 0;
					if (aid === null) return -1 * dir;
					if (bid === null) return 1 * dir;
					return aid < bid ? -1 * dir : 1 * dir;
				});
			}
			if (offset !== undefined) rows = rows.slice(offset);
			if (limit !== undefined) rows = rows.slice(0, limit);
			// SAFETY: in-memory test adapter returns stored rows for the caller's plugin model.
			return rows as never;
		},
		update: async ({ model, where, update }) => {
			const rows = tableOf(model);
			const existing = rows.find((row) => matchesWhere(row, where));
			if (!existing) {
				// SAFETY: in-memory test adapter returns null when no row matches update.
				return null as never;
			}
			const next = { ...existing, ...testRowSchema.parse(update) };
			checkUnique(model, next, existing);
			Object.assign(existing, next);
			// SAFETY: in-memory test adapter returns the updated row for the caller's plugin model.
			return { ...existing } as never;
		},
		savepoint: async (fn) => fn(),
	});
	adapter.transaction = async (cb) => cb(adapter);

	const internalAdapter = partialFake<InternalAdapter>({
		findPaymentIntentById: async (id) =>
			// SAFETY: test double returns a typed payment intent snapshot without test_clock_id wrapper.
			(paymentIntents.get(id) ?? null) as never,
		findCheckoutSessionByPaymentIntentId: async (paymentIntentId) =>
			// SAFETY: test double returns a typed checkout session snapshot without test_clock_id wrapper.
			(checkoutSessionsByPi.get(paymentIntentId) ?? null) as never,
		findCheckoutSessionInternalMetadata: async () => ({}),
		findInvoiceById: async (invoiceId) =>
			// SAFETY: test double returns a typed invoice snapshot without test_clock_id wrapper.
			(invoices.get(invoiceId) ?? null) as never,
		findInvoiceItemsByInvoice: async (invoiceId) =>
			invoiceItemsByInvoice.get(invoiceId) ?? [],
		findPriceById: async (priceId) => prices.get(priceId) ?? null,
	});

	const ctx = partialFake<SenlyPluginContext>({
		pluginId: "splits",
		namespace: "splits",
		adapter,
		internalAdapter,
		events: {
			emit: async (name, data, options) => {
				emittedEvents.push({ name, data, options });
				return partialFake<EventResponse>({
					id: `evt_${emittedEvents.length}`,
					type: name,
				});
			},
		},
		jobs: {
			enqueue: async (name, payload, options) => {
				enqueuedJobs.push({
					name,
					payload,
					options: options
						? { delay: options.delay, jobId: options.jobId }
						: undefined,
				});
				return null;
			},
		},
	});

	const withFixedNow = <T>(fn: () => Promise<T>): Promise<T> =>
		runWithClock(fixedClock("clock_test", currentNow), fn);

	const defaultOptions: ResolvedSplitsOptions = resolveSplitsOptions();

	return {
		ctx,
		adapter,
		tables,
		paymentIntents,
		checkoutSessionsByPi,
		invoices,
		invoiceItemsByInvoice,
		prices,
		emittedEvents,
		enqueuedJobs,
		defaultOptions,
		withFixedNow,
		setNow: (date: Date) => {
			currentNow = date;
		},
	};
};

const makePaymentIntent = (
	overrides: Partial<PaymentIntentResponse> & { id: string; amount: number },
): PaymentIntentResponse =>
	partialFake<PaymentIntentResponse>({
		object: "payment_intent",
		amount_received: overrides.amount,
		currency: DEFAULT_CURRENCY,
		customer_id: "cus_1",
		status: PaymentIntentStatus.SUCCEEDED,
		invoice_id: null,
		subscription_id: null,
		metadata: {},
		...overrides,
	});

const makeCheckoutSession = (
	overrides: Partial<CheckoutSessionResponse> & {
		id: string;
		payment_intent_id: string;
	},
): CheckoutSessionResponse =>
	partialFake<CheckoutSessionResponse>({
		object: "checkout_session",
		currency: DEFAULT_CURRENCY,
		customer_id: "cus_1",
		line_items: [],
		metadata: {},
		...overrides,
	});

const makeInvoice = (
	overrides: Partial<InvoiceResponse> & {
		id: string;
		subtotal: number;
		tax: number;
		discount: number;
		total: number;
	},
): InvoiceResponse =>
	partialFake<InvoiceResponse>({
		object: "invoice",
		customer_id: "cus_1",
		currency: DEFAULT_CURRENCY,
		status: InvoiceStatus.OPEN,
		balance_applied: 0,
		amount_paid: 0,
		amount_credited: 0,
		tax_credited: 0,
		amount_due: overrides.total,
		amount_remaining: overrides.total,
		lines: [],
		...overrides,
	});

const makeInvoiceItem = (
	overrides: Partial<InvoiceItemsResponse> & {
		id: string;
		invoice_id: string;
		amount: number;
	},
): InvoiceItemsResponse =>
	partialFake<InvoiceItemsResponse>({
		object: "invoice_item",
		price_id: null,
		discount_id: null,
		description: "Item",
		quantity: 1,
		unit_amount: overrides.amount,
		discount_amount: 0,
		tax_amount: 0,
		currency: DEFAULT_CURRENCY,
		metadata: {},
		...overrides,
	});

const makePrice = (id: string, productId: string): PriceResponse =>
	partialFake<PriceResponse>({
		id,
		object: "price",
		product_id: productId,
		currency: DEFAULT_CURRENCY,
		active: true,
	});

const makeRefundEvent = (
	overrides: Partial<RefundResponse> & {
		id: string;
		payment_intent_id: string;
		amount: number;
	},
	invoice: InvoiceResponse | null = null,
): SenlyRefundHookEvent => {
	const refund = partialFake<RefundResponse>({
		object: "refund",
		customer_id: "cus_1",
		currency: DEFAULT_CURRENCY,
		reason: RefundReason.REQUESTED_BY_CUSTOMER,
		status: RefundStatus.SUCCEEDED,
		from_balance: false,
		metadata: {},
		...overrides,
	});
	return {
		refundId: refund.id,
		refund,
		invoice,
		customer: null,
	};
};

describe("splits allocation, pending release, and refund offset engine", () => {
	it("applies payment_intent rule over checkout_session and governs entire paymentIntent.amount with lineItemId null", async () => {
		const h = createHarness();
		const rPi = await createRecipient(h.adapter, {
			name: "PI Recipient",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
			mode: "instant",
		});
		const rCs = await createRecipient(h.adapter, {
			name: "CS Recipient",
			destination: { type: "mobile_money", phoneNumber: "0722345678" },
			mode: "manual",
		});
		const rAccount = await createRecipient(h.adapter, {
			name: "Account Recipient",
			destination: { type: "mobile_money", phoneNumber: "0733345678" },
			mode: "instant",
		});

		const piRule = await createRule(h.adapter, {
			scope: { type: "payment_intent", paymentIntentId: "pi_override" },
			currency: DEFAULT_CURRENCY,
			shares: [{ recipientId: rPi.id, basisPoints: 7000 }],
			refundPolicy: "carry_negative",
		});
		const csRule = await createRule(h.adapter, {
			scope: { type: "checkout_session", checkoutSessionId: "cs_override" },
			currency: DEFAULT_CURRENCY,
			shares: [{ recipientId: rCs.id, basisPoints: 5000 }],
		});
		await createRule(h.adapter, {
			scope: { type: "account" },
			currency: DEFAULT_CURRENCY,
			shares: [{ recipientId: rAccount.id, basisPoints: 2000 }],
		});

		h.paymentIntents.set(
			"pi_override",
			makePaymentIntent({ id: "pi_override", amount: 50_000 }),
		);
		h.checkoutSessionsByPi.set(
			"pi_override",
			makeCheckoutSession({
				id: "cs_override",
				payment_intent_id: "pi_override",
			}),
		);

		const result = await h.withFixedNow(() =>
			allocatePaymentSplits(h.ctx, "pi_override", h.defaultOptions),
		);

		expect(result.allocations).toEqual([
			{
				recipientId: rPi.id,
				ruleId: piRule.id,
				lineItemId: null,
				amount: 35_000,
			},
		]);

		const entries = await findLedgerEntriesByPaymentIntent(
			h.adapter,
			"pi_override",
		);
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({
			recipientId: rPi.id,
			kind: "allocation_credit",
			amount: 35_000,
			ruleId: piRule.id,
			refundPolicy: "carry_negative",
			paymentIntentId: "pi_override",
			lineItemId: null,
			availableAt: null,
			idempotencyKey: `alloc:pi_override:payment:${rPi.id}`,
		});

		expect(h.emittedEvents).toHaveLength(1);
		expect(h.emittedEvents[0]).toMatchObject({
			name: "split.allocated",
			data: {
				paymentIntentId: "pi_override",
				currency: DEFAULT_CURRENCY,
				allocations: [
					{
						recipientId: rPi.id,
						ruleId: piRule.id,
						lineItemId: null,
						amount: 35_000,
					},
				],
			},
		});

		expect(h.enqueuedJobs).toHaveLength(1);
		expect(h.enqueuedJobs[0]).toMatchObject({
			name: SPLIT_JOB_INITIATE_INSTANT_PAYOUT,
			payload: { recipientId: rPi.id, currency: DEFAULT_CURRENCY },
		});

		h.paymentIntents.set(
			"pi_cs_only",
			makePaymentIntent({ id: "pi_cs_only", amount: 40_000 }),
		);
		h.checkoutSessionsByPi.set(
			"pi_cs_only",
			makeCheckoutSession({
				id: "cs_override",
				payment_intent_id: "pi_cs_only",
			}),
		);

		const csResult = await h.withFixedNow(() =>
			allocatePaymentSplits(h.ctx, "pi_cs_only", h.defaultOptions),
		);
		expect(csResult.allocations).toEqual([
			{
				recipientId: rCs.id,
				ruleId: csRule.id,
				lineItemId: null,
				amount: 20_000,
			},
		]);
		expect(h.enqueuedJobs).toHaveLength(1);
	});

	it("resolves price -> product -> account per line item on a partially paid multi-item invoice respecting pre_tax vs gross and snapshotting ruleId and refundPolicy", async () => {
		const h = createHarness();
		const rPrice = await createRecipient(h.adapter, {
			name: "Price Vendor",
			destination: { type: "mobile_money", phoneNumber: "0711111111" },
			mode: "manual",
		});
		const rProduct = await createRecipient(h.adapter, {
			name: "Product Vendor",
			destination: { type: "mobile_money", phoneNumber: "0722222222" },
			mode: "manual",
		});
		const rAccount = await createRecipient(h.adapter, {
			name: "Account Vendor",
			destination: { type: "mobile_money", phoneNumber: "0733333333" },
			mode: "manual",
		});

		const priceRule = await createRule(h.adapter, {
			scope: { type: "price", priceId: "price_1" },
			currency: DEFAULT_CURRENCY,
			base: "pre_tax",
			refundPolicy: "unpaid_only",
			shares: [{ recipientId: rPrice.id, basisPoints: 5000 }],
		});
		const productRule = await createRule(h.adapter, {
			scope: { type: "product", productId: "prod_2" },
			currency: DEFAULT_CURRENCY,
			base: "gross",
			refundPolicy: "carry_negative",
			shares: [{ recipientId: rProduct.id, basisPoints: 5000 }],
		});
		const accountRule = await createRule(h.adapter, {
			scope: { type: "account" },
			currency: DEFAULT_CURRENCY,
			base: "pre_tax",
			refundPolicy: "carry_negative",
			shares: [{ recipientId: rAccount.id, basisPoints: 2500 }],
		});

		h.prices.set("price_1", makePrice("price_1", "prod_1"));
		h.prices.set("price_2", makePrice("price_2", "prod_2"));
		h.prices.set("price_3", makePrice("price_3", "prod_3"));

		h.invoices.set(
			"in_partial",
			makeInvoice({
				id: "in_partial",
				subtotal: 28_000,
				discount: 2_000,
				tax: 4_000,
				total: 30_000,
			}),
		);
		h.invoiceItemsByInvoice.set("in_partial", [
			makeInvoiceItem({
				id: "il_1",
				invoice_id: "in_partial",
				price_id: "price_1",
				amount: 12_000,
				discount_amount: 2_000,
				tax_amount: 1_600,
			}),
			makeInvoiceItem({
				id: "il_2",
				invoice_id: "in_partial",
				price_id: "price_2",
				amount: 10_000,
				discount_amount: 0,
				tax_amount: 1_600,
			}),
			makeInvoiceItem({
				id: "il_3",
				invoice_id: "in_partial",
				price_id: "price_3",
				amount: 6_000,
				discount_amount: 0,
				tax_amount: 800,
			}),
		]);
		h.paymentIntents.set(
			"pi_partial",
			makePaymentIntent({
				id: "pi_partial",
				amount: 15_000,
				invoice_id: "in_partial",
			}),
		);

		const result = await h.withFixedNow(() =>
			allocatePaymentSplits(h.ctx, "pi_partial", h.defaultOptions),
		);

		expect(result.allocations).toEqual([
			{
				recipientId: rPrice.id,
				ruleId: priceRule.id,
				lineItemId: "il_1",
				amount: 2_500,
			},
			{
				recipientId: rProduct.id,
				ruleId: productRule.id,
				lineItemId: "il_2",
				amount: 2_900,
			},
			{
				recipientId: rAccount.id,
				ruleId: accountRule.id,
				lineItemId: "il_3",
				amount: 750,
			},
		]);

		const entries = await findLedgerEntriesByPaymentIntent(
			h.adapter,
			"pi_partial",
		);
		expect(entries).toHaveLength(3);
		expect(entries[0]).toMatchObject({
			recipientId: rPrice.id,
			ruleId: priceRule.id,
			refundPolicy: "unpaid_only",
			lineItemId: "il_1",
			amount: 2_500,
			idempotencyKey: `alloc:pi_partial:il_1:${rPrice.id}`,
		});
		expect(entries[1]).toMatchObject({
			recipientId: rProduct.id,
			ruleId: productRule.id,
			refundPolicy: "carry_negative",
			lineItemId: "il_2",
			amount: 2_900,
			idempotencyKey: `alloc:pi_partial:il_2:${rProduct.id}`,
		});
		expect(entries[2]).toMatchObject({
			recipientId: rAccount.id,
			ruleId: accountRule.id,
			refundPolicy: "carry_negative",
			lineItemId: "il_3",
			amount: 750,
			idempotencyKey: `alloc:pi_partial:il_3:${rAccount.id}`,
		});
		expect(h.emittedEvents).toHaveLength(1);
		expect(h.emittedEvents[0]?.name).toBe("split.allocated");
	});

	it("is idempotent on replay with zero duplicate ledger rows, events, or jobs", async () => {
		const h = createHarness();
		const recipient = await createRecipient(h.adapter, {
			name: "Seller",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
			mode: "instant",
		});
		const rule = await createRule(h.adapter, {
			scope: { type: "account" },
			currency: DEFAULT_CURRENCY,
			shares: [{ recipientId: recipient.id, basisPoints: 8000 }],
		});
		h.paymentIntents.set(
			"pi_replay",
			makePaymentIntent({ id: "pi_replay", amount: 25_000 }),
		);

		const first = await h.withFixedNow(() =>
			allocatePaymentSplits(h.ctx, "pi_replay", h.defaultOptions),
		);
		const second = await h.withFixedNow(() =>
			allocatePaymentSplits(h.ctx, "pi_replay", h.defaultOptions),
		);

		expect(first.allocations).toEqual([
			{
				recipientId: recipient.id,
				ruleId: rule.id,
				lineItemId: null,
				amount: 20_000,
			},
		]);
		expect(second.allocations).toEqual(first.allocations);
		expect(
			await findLedgerEntriesByPaymentIntent(h.adapter, "pi_replay"),
		).toHaveLength(1);
		expect(h.emittedEvents).toHaveLength(1);
		expect(h.enqueuedJobs).toHaveLength(1);
	});

	it("holds delayed allocations until releasePendingSplit appends allocation_released and enqueues instant payout when active", async () => {
		const allocatedAt = new Date("2026-12-10T10:00:00.000Z");
		const h = createHarness(allocatedAt);
		const instantRecipient = await createRecipient(h.adapter, {
			name: "Instant Seller",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
			mode: "instant",
		});
		const pausedRecipient = await createRecipient(h.adapter, {
			name: "Paused Seller",
			destination: { type: "mobile_money", phoneNumber: "0722345678" },
			mode: "instant",
		});
		await setRecipientStatus(h.adapter, pausedRecipient.id, "paused");

		await createRule(h.adapter, {
			scope: { type: "account" },
			currency: DEFAULT_CURRENCY,
			releaseDelayHours: 24,
			shares: [
				{ recipientId: instantRecipient.id, basisPoints: 6000 },
				{ recipientId: pausedRecipient.id, basisPoints: 2000 },
			],
		});
		h.paymentIntents.set(
			"pi_delayed",
			makePaymentIntent({ id: "pi_delayed", amount: 20_000 }),
		);

		await h.withFixedNow(() =>
			allocatePaymentSplits(h.ctx, "pi_delayed", h.defaultOptions),
		);

		const expectedAvailableAt = new Date(
			allocatedAt.getTime() + 24 * 3_600_000,
		).toISOString();
		const entries = await findLedgerEntriesByPaymentIntent(
			h.adapter,
			"pi_delayed",
		);
		expect(entries).toHaveLength(2);
		for (const entry of entries) {
			expect(entry.availableAt).toBe(expectedAvailableAt);
		}

		const releaseJobs = h.enqueuedJobs.filter(
			(job) => job.name === SPLIT_JOB_RELEASE_PENDING,
		);
		expect(releaseJobs).toHaveLength(2);
		expect(releaseJobs[0]).toMatchObject({
			name: SPLIT_JOB_RELEASE_PENDING,
			payload: {
				recipientId: instantRecipient.id,
				paymentIntentId: "pi_delayed",
			},
			options: {
				delay: 24 * 3_600_000,
			},
		});
		expect(
			h.enqueuedJobs.filter(
				(job) => job.name === SPLIT_JOB_INITIATE_INSTANT_PAYOUT,
			),
		).toHaveLength(0);

		const instantBalanceBefore = computeSplitBalance({
			recipientId: instantRecipient.id,
			currency: DEFAULT_CURRENCY,
			entries: await findAllLedgerEntriesByRecipient(h.adapter, {
				recipientId: instantRecipient.id,
				currency: DEFAULT_CURRENCY,
			}),
			payouts: await findAllSplitPayoutsByRecipient(h.adapter, {
				recipientId: instantRecipient.id,
				currency: DEFAULT_CURRENCY,
			}),
			now: allocatedAt,
		});
		expect(instantBalanceBefore.pending).toBe(12_000);
		expect(instantBalanceBefore.available).toBe(0);

		const instantCredit = entries.find(
			(e) => e.recipientId === instantRecipient.id,
		);
		expect(instantCredit).toBeDefined();

		const released = await h.withFixedNow(() =>
			releasePendingSplit(
				h.ctx,
				{ recipientId: instantRecipient.id, paymentIntentId: "pi_delayed" },
				h.defaultOptions,
			),
		);
		expect(released).toEqual({
			releasedAmount: 12_000,
			currency: DEFAULT_CURRENCY,
		});

		const updatedEntries = await findLedgerEntriesByPaymentIntent(
			h.adapter,
			"pi_delayed",
			{ recipientId: instantRecipient.id },
		);
		const releaseMarker = updatedEntries.find(
			(e) => e.kind === "allocation_released",
		);
		expect(releaseMarker).toMatchObject({
			kind: "allocation_released",
			amount: 0,
			idempotencyKey: `release:${instantCredit?.id}`,
		});

		const instantBalanceAfter = computeSplitBalance({
			recipientId: instantRecipient.id,
			currency: DEFAULT_CURRENCY,
			entries: await findAllLedgerEntriesByRecipient(h.adapter, {
				recipientId: instantRecipient.id,
				currency: DEFAULT_CURRENCY,
			}),
			payouts: await findAllSplitPayoutsByRecipient(h.adapter, {
				recipientId: instantRecipient.id,
				currency: DEFAULT_CURRENCY,
			}),
			now: allocatedAt,
		});
		expect(instantBalanceAfter.pending).toBe(0);
		expect(instantBalanceAfter.available).toBe(12_000);

		const instantPayoutJobs = h.enqueuedJobs.filter(
			(job) => job.name === SPLIT_JOB_INITIATE_INSTANT_PAYOUT,
		);
		expect(instantPayoutJobs).toHaveLength(1);
		expect(instantPayoutJobs[0]).toMatchObject({
			name: SPLIT_JOB_INITIATE_INSTANT_PAYOUT,
			payload: { recipientId: instantRecipient.id, currency: DEFAULT_CURRENCY },
		});

		const replayRelease = await h.withFixedNow(() =>
			releasePendingSplit(
				h.ctx,
				{ recipientId: instantRecipient.id, paymentIntentId: "pi_delayed" },
				h.defaultOptions,
			),
		);
		expect(replayRelease).toEqual({
			releasedAmount: 0,
			currency: DEFAULT_CURRENCY,
		});
		expect(
			h.enqueuedJobs.filter(
				(job) => job.name === SPLIT_JOB_INITIATE_INSTANT_PAYOUT,
			),
		).toHaveLength(1);

		const pausedRelease = await h.withFixedNow(() =>
			releasePendingSplit(
				h.ctx,
				{ recipientId: pausedRecipient.id, paymentIntentId: "pi_delayed" },
				h.defaultOptions,
			),
		);
		expect(pausedRelease).toEqual({
			releasedAmount: 4_000,
			currency: DEFAULT_CURRENCY,
		});
		expect(
			h.enqueuedJobs.filter(
				(job) => job.name === SPLIT_JOB_INITIATE_INSTANT_PAYOUT,
			),
		).toHaveLength(1);
	});

	it("uses snapshotted refundPolicy and ruleId from allocation_credit when rule is archived before a 50% partial refund on a partially paid invoice", async () => {
		const h = createHarness();
		const recipient = await createRecipient(h.adapter, {
			name: "Archived Rule Seller",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
			mode: "manual",
		});
		const rule = await createRule(h.adapter, {
			scope: { type: "price", priceId: "price_arch" },
			currency: DEFAULT_CURRENCY,
			base: "pre_tax",
			refundPolicy: "carry_negative",
			shares: [{ recipientId: recipient.id, basisPoints: 5000 }],
		});

		h.prices.set("price_arch", makePrice("price_arch", "prod_arch"));
		h.invoices.set(
			"in_arch",
			makeInvoice({
				id: "in_arch",
				subtotal: 20_000,
				discount: 0,
				tax: 0,
				total: 20_000,
			}),
		);
		h.invoiceItemsByInvoice.set("in_arch", [
			makeInvoiceItem({
				id: "il_arch_1",
				invoice_id: "in_arch",
				price_id: "price_arch",
				amount: 20_000,
			}),
		]);
		h.paymentIntents.set(
			"pi_arch",
			makePaymentIntent({
				id: "pi_arch",
				amount: 10_000,
				invoice_id: "in_arch",
			}),
		);

		await h.withFixedNow(() =>
			allocatePaymentSplits(h.ctx, "pi_arch", h.defaultOptions),
		);
		await archiveRule(h.adapter, rule.id);

		await h.withFixedNow(() =>
			applyRefundSplits(
				h.ctx,
				makeRefundEvent({
					id: "ref_arch_50",
					payment_intent_id: "pi_arch",
					amount: 5_000,
				}),
			),
		);

		const entries = await findLedgerEntriesByPaymentIntent(
			h.adapter,
			"pi_arch",
		);
		const refundDebit = entries.find((e) => e.kind === "refund_debit");
		expect(refundDebit).toMatchObject({
			recipientId: recipient.id,
			kind: "refund_debit",
			amount: -2_500,
			ruleId: rule.id,
			refundPolicy: "carry_negative",
			refundId: "ref_arch_50",
			idempotencyKey: `refund:ref_arch_50:${recipient.id}`,
		});

		const refundOffsetEvents = h.emittedEvents.filter(
			(event) => event.name === "split.refund_offset",
		);
		expect(refundOffsetEvents).toHaveLength(1);
		expect(refundOffsetEvents[0]?.data).toEqual({
			refundId: "ref_arch_50",
			paymentIntentId: "pi_arch",
			currency: DEFAULT_CURRENCY,
			offsets: [
				{
					recipientId: recipient.id,
					pendingOffset: 0,
					availableOffset: 2_500,
				},
			],
		});

		await h.withFixedNow(() =>
			applyRefundSplits(
				h.ctx,
				makeRefundEvent({
					id: "ref_arch_50",
					payment_intent_id: "pi_arch",
					amount: 5_000,
				}),
			),
		);
		expect(
			(await findLedgerEntriesByPaymentIntent(h.adapter, "pi_arch")).filter(
				(e) => e.kind === "refund_debit",
			),
		).toHaveLength(1);
		expect(
			h.emittedEvents.filter((event) => event.name === "split.refund_offset"),
		).toHaveLength(1);
	});

	it("consumes pending credits first without negative balance, triggers split.balance_negative under carry_negative, and clamps at 0 under unpaid_only", async () => {
		const allocatedAt = new Date("2026-12-10T10:00:00.000Z");
		const h = createHarness(allocatedAt);

		const pendingRecipient = await createRecipient(h.adapter, {
			name: "Pending Seller",
			destination: { type: "mobile_money", phoneNumber: "0711000001" },
			mode: "manual",
		});
		await createRule(h.adapter, {
			scope: { type: "payment_intent", paymentIntentId: "pi_pending_ref" },
			currency: DEFAULT_CURRENCY,
			releaseDelayHours: 48,
			refundPolicy: "carry_negative",
			shares: [{ recipientId: pendingRecipient.id, basisPoints: 8000 }],
		});
		h.paymentIntents.set(
			"pi_pending_ref",
			makePaymentIntent({ id: "pi_pending_ref", amount: 10_000 }),
		);

		await h.withFixedNow(() =>
			allocatePaymentSplits(h.ctx, "pi_pending_ref", h.defaultOptions),
		);
		await h.withFixedNow(() =>
			applyRefundSplits(
				h.ctx,
				makeRefundEvent({
					id: "ref_pending_partial",
					payment_intent_id: "pi_pending_ref",
					amount: 5_000,
				}),
			),
		);

		const pendingEntries = await findLedgerEntriesByPaymentIntent(
			h.adapter,
			"pi_pending_ref",
		);
		expect(
			pendingEntries.find((e) => e.kind === "pending_refund_debit"),
		).toMatchObject({
			recipientId: pendingRecipient.id,
			amount: -4_000,
			idempotencyKey: `prefund:ref_pending_partial:${pendingRecipient.id}`,
		});
		expect(pendingEntries.filter((e) => e.kind === "refund_debit")).toEqual([]);
		expect(
			h.emittedEvents.filter(
				(event) => event.name === "split.balance_negative",
			),
		).toEqual([]);

		const releasedAfterPendingRefund = await h.withFixedNow(() =>
			releasePendingSplit(
				h.ctx,
				{
					recipientId: pendingRecipient.id,
					paymentIntentId: "pi_pending_ref",
				},
				h.defaultOptions,
			),
		);
		expect(releasedAfterPendingRefund).toEqual({
			releasedAmount: 4_000,
			currency: DEFAULT_CURRENCY,
		});

		const carryRecipient = await createRecipient(h.adapter, {
			name: "Carry Seller",
			destination: { type: "mobile_money", phoneNumber: "0711000002" },
			mode: "manual",
		});
		await createRule(h.adapter, {
			scope: { type: "payment_intent", paymentIntentId: "pi_carry" },
			currency: DEFAULT_CURRENCY,
			refundPolicy: "carry_negative",
			shares: [{ recipientId: carryRecipient.id, basisPoints: 8000 }],
		});
		h.paymentIntents.set(
			"pi_carry",
			makePaymentIntent({ id: "pi_carry", amount: 10_000 }),
		);
		await h.withFixedNow(() =>
			allocatePaymentSplits(h.ctx, "pi_carry", h.defaultOptions),
		);
		await appendLedgerEntry(h.adapter, {
			recipientId: carryRecipient.id,
			currency: DEFAULT_CURRENCY,
			kind: "payout_reserved",
			amount: -8_000,
			splitPayoutId: "sppo_paid_1",
			idempotencyKey: "reserve:sppo_paid_1",
		});

		await h.withFixedNow(() =>
			applyRefundSplits(
				h.ctx,
				makeRefundEvent({
					id: "ref_carry_full",
					payment_intent_id: "pi_carry",
					amount: 10_000,
				}),
			),
		);

		const carryBalance = computeSplitBalance({
			recipientId: carryRecipient.id,
			currency: DEFAULT_CURRENCY,
			entries: await findAllLedgerEntriesByRecipient(h.adapter, {
				recipientId: carryRecipient.id,
				currency: DEFAULT_CURRENCY,
			}),
			payouts: [],
			now: allocatedAt,
		});
		expect(carryBalance.available).toBe(-8_000);

		const negativeEvents = h.emittedEvents.filter(
			(event) => event.name === "split.balance_negative",
		);
		expect(negativeEvents).toHaveLength(1);
		expect(negativeEvents[0]?.data).toEqual({
			recipientId: carryRecipient.id,
			currency: DEFAULT_CURRENCY,
			available: -8_000,
		});

		const unpaidOnlyRecipient = await createRecipient(h.adapter, {
			name: "Unpaid Only Seller",
			destination: { type: "mobile_money", phoneNumber: "0711000003" },
			mode: "manual",
		});
		await createRule(h.adapter, {
			scope: { type: "payment_intent", paymentIntentId: "pi_unpaid_only" },
			currency: DEFAULT_CURRENCY,
			refundPolicy: "unpaid_only",
			shares: [{ recipientId: unpaidOnlyRecipient.id, basisPoints: 8000 }],
		});
		h.paymentIntents.set(
			"pi_unpaid_only",
			makePaymentIntent({ id: "pi_unpaid_only", amount: 10_000 }),
		);
		await h.withFixedNow(() =>
			allocatePaymentSplits(h.ctx, "pi_unpaid_only", h.defaultOptions),
		);
		await appendLedgerEntry(h.adapter, {
			recipientId: unpaidOnlyRecipient.id,
			currency: DEFAULT_CURRENCY,
			kind: "payout_reserved",
			amount: -6_000,
			splitPayoutId: "sppo_paid_2",
			idempotencyKey: "reserve:sppo_paid_2",
		});

		await h.withFixedNow(() =>
			applyRefundSplits(
				h.ctx,
				makeRefundEvent({
					id: "ref_unpaid_only",
					payment_intent_id: "pi_unpaid_only",
					amount: 10_000,
				}),
			),
		);

		const unpaidOnlyBalance = computeSplitBalance({
			recipientId: unpaidOnlyRecipient.id,
			currency: DEFAULT_CURRENCY,
			entries: await findAllLedgerEntriesByRecipient(h.adapter, {
				recipientId: unpaidOnlyRecipient.id,
				currency: DEFAULT_CURRENCY,
			}),
			payouts: [],
			now: allocatedAt,
		});
		expect(unpaidOnlyBalance.available).toBe(0);
		expect(
			h.emittedEvents.filter(
				(event) => event.name === "split.balance_negative",
			),
		).toHaveLength(1);

		const drainedUnpaidOnlyRecipient = await createRecipient(h.adapter, {
			name: "Fully Paid Unpaid Only Seller",
			destination: { type: "mobile_money", phoneNumber: "0711000004" },
			mode: "manual",
		});
		await createRule(h.adapter, {
			scope: { type: "payment_intent", paymentIntentId: "pi_unpaid_zero" },
			currency: DEFAULT_CURRENCY,
			refundPolicy: "unpaid_only",
			shares: [
				{ recipientId: drainedUnpaidOnlyRecipient.id, basisPoints: 8000 },
			],
		});
		h.paymentIntents.set(
			"pi_unpaid_zero",
			makePaymentIntent({ id: "pi_unpaid_zero", amount: 10_000 }),
		);
		await h.withFixedNow(() =>
			allocatePaymentSplits(h.ctx, "pi_unpaid_zero", h.defaultOptions),
		);
		await appendLedgerEntry(h.adapter, {
			recipientId: drainedUnpaidOnlyRecipient.id,
			currency: DEFAULT_CURRENCY,
			kind: "payout_reserved",
			amount: -8_000,
			splitPayoutId: "sppo_paid_3",
			idempotencyKey: "reserve:sppo_paid_3",
		});

		const eventCountBeforeZero = h.emittedEvents.length;
		await h.withFixedNow(() =>
			applyRefundSplits(
				h.ctx,
				makeRefundEvent({
					id: "ref_unpaid_zero",
					payment_intent_id: "pi_unpaid_zero",
					amount: 10_000,
				}),
			),
		);

		expect(
			(
				await findLedgerEntriesByPaymentIntent(h.adapter, "pi_unpaid_zero")
			).filter((e) => e.kind === "refund_debit"),
		).toEqual([]);
		expect(h.emittedEvents).toHaveLength(eventCountBeforeZero);
	});

	it("gates instant payout enqueue by recipient minimumPayout and resolves standalone checkout payments cleanly", async () => {
		const h = createHarness();
		const recipient = await createRecipient(h.adapter, {
			name: "Threshold Seller",
			destination: { type: "mobile_money", phoneNumber: "0712000009" },
			mode: "instant",
			minimumPayout: [{ amount: 5_000, currency: DEFAULT_CURRENCY }],
		});

		h.paymentIntents.set(
			"pi_no_rule",
			makePaymentIntent({ id: "pi_no_rule", amount: 10_000 }),
		);
		const unmatched = await h.withFixedNow(() =>
			allocatePaymentSplits(h.ctx, "pi_no_rule", h.defaultOptions),
		);
		expect(unmatched).toEqual({ allocations: [] });
		expect(h.emittedEvents).toHaveLength(0);

		h.prices.set("price_solo", makePrice("price_solo", "prod_solo"));
		const productRule = await createRule(h.adapter, {
			scope: { type: "product", productId: "prod_solo" },
			currency: DEFAULT_CURRENCY,
			shares: [{ recipientId: recipient.id, basisPoints: 5000 }],
		});

		h.paymentIntents.set(
			"pi_solo_1",
			makePaymentIntent({ id: "pi_solo_1", amount: 6_000 }),
		);
		h.checkoutSessionsByPi.set(
			"pi_solo_1",
			makeCheckoutSession({
				id: "cs_solo_1",
				payment_intent_id: "pi_solo_1",
				line_items: [
					{
						id: 1,
						object: "checkout_session_line_item",
						session_id: "cs_solo_1",
						price_id: "price_solo",
						quantity: 1,
						created_at: 1_700_000_000,
					},
				],
			}),
		);

		const firstSolo = await h.withFixedNow(() =>
			allocatePaymentSplits(h.ctx, "pi_solo_1", h.defaultOptions),
		);
		expect(firstSolo.allocations).toEqual([
			{
				recipientId: recipient.id,
				ruleId: productRule.id,
				lineItemId: null,
				amount: 3_000,
			},
		]);
		expect(h.enqueuedJobs).toHaveLength(0);

		h.paymentIntents.set(
			"pi_solo_2",
			makePaymentIntent({ id: "pi_solo_2", amount: 4_000 }),
		);
		h.checkoutSessionsByPi.set(
			"pi_solo_2",
			makeCheckoutSession({
				id: "cs_solo_2",
				payment_intent_id: "pi_solo_2",
				line_items: [
					{
						id: 2,
						object: "checkout_session_line_item",
						session_id: "cs_solo_2",
						price_id: "price_solo",
						quantity: 1,
						created_at: 1_700_000_001,
					},
				],
			}),
		);

		await h.withFixedNow(() =>
			allocatePaymentSplits(h.ctx, "pi_solo_2", h.defaultOptions),
		);
		expect(h.enqueuedJobs).toHaveLength(1);
		expect(h.enqueuedJobs[0]).toMatchObject({
			name: SPLIT_JOB_INITIATE_INSTANT_PAYOUT,
			payload: { recipientId: recipient.id, currency: DEFAULT_CURRENCY },
		});
	});

	it("evaluates instant-payout eligibility post-commit so concurrent cumulative credits trigger initiateInstantPayout under READ COMMITTED", async () => {
		const h = createHarness();
		const recipient = await createRecipient(h.adapter, {
			name: "Concurrent Seller",
			destination: { type: "mobile_money", phoneNumber: "0712000010" },
			mode: "instant",
		});
		await createRule(h.adapter, {
			scope: { type: "account" },
			currency: DEFAULT_CURRENCY,
			shares: [{ recipientId: recipient.id, basisPoints: 5000 }],
		});

		h.paymentIntents.set(
			"pi_concurrent_1",
			makePaymentIntent({ id: "pi_concurrent_1", amount: 1_200 }),
		);
		h.paymentIntents.set(
			"pi_concurrent_2",
			makePaymentIntent({ id: "pi_concurrent_2", amount: 1_200 }),
		);

		let insertedInTx = 0;
		const bothInserted = Promise.withResolvers<void>();
		let recipientReadsInsideTx = 0;
		const baseAdapter = h.adapter;

		baseAdapter.transaction = async (cb) => {
			const stagedLedgerRows: TestRow[] = [];
			const txAdapter = partialFake<DBAdapter>({
				...baseAdapter,
				create: async ({ model, data, forceAllowId }) => {
					if (model !== "split_ledger_entries") {
						return baseAdapter.create({ model, data, forceAllowId });
					}
					const row = { ...testRowSchema.parse(data) };
					stagedLedgerRows.push(row);
					insertedInTx += 1;
					if (insertedInTx === 2) {
						bothInserted.resolve();
					}
					await bothInserted.promise;
					// SAFETY: transaction-isolated test double returns the staged ledger row.
					return { ...row } as never;
				},
				findOne: async ({ model, where }) => {
					if (model === "split_recipients") {
						recipientReadsInsideTx += 1;
					}
					if (model === "split_ledger_entries") {
						const staged = stagedLedgerRows.find((row) =>
							matchesWhere(row, where),
						);
						if (staged) {
							// SAFETY: transaction-isolated test double returns its own staged ledger row.
							return { ...staged } as never;
						}
					}
					return baseAdapter.findOne({ model, where });
				},
				findMany: async ({ model, where, limit, offset, sortBy, lock }) => {
					if (model !== "split_ledger_entries") {
						return baseAdapter.findMany({
							model,
							where,
							limit,
							offset,
							sortBy,
							lock,
						});
					}
					const committed = await baseAdapter.findMany({
						model,
						where,
						sortBy,
						lock,
					});
					const visibleStaged = stagedLedgerRows.flatMap((row) =>
						matchesWhere(row, where) ? [{ ...row }] : [],
					);
					const combined = [...committed, ...visibleStaged];
					const sliced =
						offset !== undefined ? combined.slice(offset) : combined;
					// SAFETY: transaction-isolated test double returns committed plus own staged ledger rows.
					return (
						limit !== undefined ? sliced.slice(0, limit) : sliced
					) as never;
				},
			});

			const result = await cb(txAdapter);
			const committedLedger = h.tables.get("split_ledger_entries") ?? [];
			committedLedger.push(...stagedLedgerRows);
			h.tables.set("split_ledger_entries", committedLedger);
			return result;
		};

		await h.withFixedNow(() =>
			Promise.all([
				allocatePaymentSplits(h.ctx, "pi_concurrent_1", h.defaultOptions),
				allocatePaymentSplits(h.ctx, "pi_concurrent_2", h.defaultOptions),
			]),
		);

		expect(recipientReadsInsideTx).toBe(0);
		expect(h.tables.get("split_ledger_entries")).toHaveLength(2);
		const instantJobs = h.enqueuedJobs.filter(
			(job) => job.name === SPLIT_JOB_INITIATE_INSTANT_PAYOUT,
		);
		expect(instantJobs.length).toBeGreaterThanOrEqual(1);
		expect(instantJobs[0]).toMatchObject({
			name: SPLIT_JOB_INITIATE_INSTANT_PAYOUT,
			payload: { recipientId: recipient.id, currency: DEFAULT_CURRENCY },
		});
	});

	it("returns cleanly as a no-op with zero ledger writes and zero events for non-KES payments and refunds", async () => {
		const h = createHarness();
		const recipient = await createRecipient(h.adapter, {
			name: "KES Seller",
			destination: { type: "mobile_money", phoneNumber: "0712345678" },
		});
		await createRule(h.adapter, {
			scope: { type: "account" },
			currency: DEFAULT_CURRENCY,
			shares: [{ recipientId: recipient.id, basisPoints: 5000 }],
		});

		h.paymentIntents.set(
			"pi_usd",
			makePaymentIntent({
				id: "pi_usd",
				amount: 10_000,
				currency: Currency.USD,
			}),
		);

		const allocResult = await h.withFixedNow(() =>
			allocatePaymentSplits(h.ctx, "pi_usd", h.defaultOptions),
		);
		expect(allocResult).toEqual({ allocations: [] });

		await h.withFixedNow(() =>
			applyRefundSplits(
				h.ctx,
				makeRefundEvent({
					id: "ref_usd",
					payment_intent_id: "pi_usd",
					amount: 5_000,
					currency: Currency.USD,
				}),
			),
		);

		expect(h.tables.get("split_ledger_entries") ?? []).toHaveLength(0);
		expect(h.emittedEvents).toHaveLength(0);
		expect(h.enqueuedJobs).toHaveLength(0);
	});
});
