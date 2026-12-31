import { createCheckoutClient } from "@senly/billing-core";
import {
	CheckoutSessionMode,
	CheckoutSessionStatus,
	CreditNoteOutcome,
	CreditNoteReason,
	CreditNoteStatus,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
	Price,
} from "@senly/shared";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { getRouterEndpoints, router } from "@/core/api";
import {
	BUYER_ATTEMPT_POLL_LIMIT,
	BUYER_REPORT_TRANSACTION_LIMIT,
} from "@/core/api/routes/pay/buyer-views";
import { renderCreditNoteDocument } from "@/core/documents/credit-note-document";
import { renderInvoiceDocument } from "@/core/documents/invoice-document";
import type {
	NextActionBody,
	PaymentProviderAdapter,
	ProviderAsset,
	ProviderNetwork,
} from "@/core/payments/contract";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { initializeRedis, resetRedis } from "@/core/redis";
import type { CreditNoteResponse, InvoiceResponse } from "@/core/schemas";
import type {
	PaymentAttemptRecord,
	PaymentContext,
} from "@/core/types/context";
import type { RedisClient } from "@/core/types/redis";
import { darajaFixtureEnv, testDarajaProvider } from "@/test-support/daraja";
import {
	asInternalAdapter,
	fakeTransactionAdapter,
	withInitiationClaim,
} from "@/test-support/initiation-claim";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import { installCatalog } from "@/test-support/provider-scope";

const BASE = "https://api.acme.test/api/billing";
const SESSION_ID = "cs_01923f3a-7c2e-7000-8000-000000000001";
const PRICE_ID = "price_01923f3a-7c2e-7000-8000-000000000001";
const SESSION_TOKEN = "cs_pub_buyer_flow_token_01";
const INVOICE_TOKEN = "pay_buyer_flow_token_01";
const BUYER_PHONE = "+254712345678";
const CUSTOMER_EMAIL = "amina@example.co.ke";

type QueuedJob = {
	type: string;
	data: { attempt_id?: string; payment_intent_id?: string };
};

type FakeSessionRow = {
	id: string;
	object: "checkout_session";
	status: CheckoutSessionStatus;
	mode: CheckoutSessionMode;
	customer_id: string;
	customer_email: string;
	test_clock_id: string | null;
	payment_intent_id: string | null;
	subscription_id: string | null;
	public_token: string;
	checkout_link: { token: string; path: string; url: string };
	url: string;
	success_url: string;
	cancel_url: string;
	allow_promotion_codes: boolean;
	discounts: never[];
	discount_id: string | null;
	promotion_code_id: string | null;
	amount_subtotal: number;
	amount_discount: number;
	amount_tax: number;
	amount_total: number;
	currency: Currency;
	alternate_currencies: Currency[];
	trial_period_days: number | null;
	completed_at: number | null;
	expires_at: number;
	created_at: number;
	updated_at: number;
	metadata: { _senly_internal: string; order_ref: string };
	line_items: Array<{
		id: number;
		object: "checkout_session_line_item";
		session_id: string;
		price_id: string;
		quantity: number;
		created_at: number;
	}>;
};

type FakeInvoiceRow = {
	id: string;
	number: string;
	customer_id: string;
	status: InvoiceStatus;
	subtotal: number;
	discount: number;
	tax: number;
	total: number;
	amount_subtotal: number;
	amount_discount: number;
	amount_tax: number;
	amount_due: number;
	currency: Currency;
	description: string;
	subscription_id: string | null;
	payment_intent_id: string | null;
	payment_token: string;
	test_clock_id: string | null;
	lines: Array<{
		description: string;
		quantity: number;
		unit_amount: number;
		amount: number;
	}>;
};

type FakePaymentIntentRow = {
	id: string;
	status: PaymentIntentStatus;
	provider: string;
	provider_account_id: string;
	test_clock_id: string | null;
	amount?: number;
	currency?: Currency;
	phone_number?: string;
	customer_id?: string;
	invoice_id?: string;
	description?: string;
	latest_attempt?: { id: string };
};

type FakePriceRow = {
	id: string;
	product_id: string;
	currency: Currency;
	unit_amount: number;
	type: Price;
	active: boolean;
	deleted: boolean;
};

type PayAttemptEnvelope = {
	payment_attempt: { id: string };
};

type FakePreparedAttempt = {
	provider?: string;
	network?: string;
	flow?: string;
	asset_id?: string;
	asset_symbol?: string;
	asset_decimals?: number;
	asset_unit?: string;
	asset_amount?: bigint;
	account?: string;
	payer_type?: "phone" | "address" | null;
	payer_identifier?: string | null;
	next_action?: NextActionBody | null;
};

type FakePaymentMethodPayer = {
	id: string;
	customer_id: string | null;
	provider: string;
	payer: { type: "phone" | "address"; value: string; display: string } | null;
	deleted_at: number | null;
};

type ErrorCodeEnvelope = {
	error: { code: string; message: string };
};

type RoutedEndpoint = {
	path: string;
	options: { metadata?: { SERVER_ONLY?: boolean } };
};

const createMemoryRedis = () => {
	const hits = new Map<string, number[]>();
	const consumeAll = async (
		buckets: Parameters<RedisClient["consumeAll"]>[0],
	) => {
		const now = Date.now();
		const windows = buckets.map(({ key, windowSeconds }) =>
			(hits.get(key) ?? []).filter((at) => at > now - windowSeconds * 1000),
		);
		const results = buckets.map(({ maxRequests, windowSeconds }, index) => {
			const inWindow = windows[index] ?? [];
			const admitted = inWindow.length < maxRequests;
			return {
				admitted,
				count: admitted ? inWindow.length + 1 : inWindow.length,
				remaining: Math.max(
					0,
					maxRequests - (admitted ? inWindow.length + 1 : inWindow.length),
				),
				reset: (inWindow[0] ?? now) + windowSeconds * 1000,
			};
		});
		const admitted = results.every((result) => result.admitted);
		for (const [index, { key }] of buckets.entries()) {
			const inWindow = windows[index] ?? [];
			if (admitted) inWindow.push(now);
			hits.set(key, inWindow);
		}
		return results;
	};
	return {
		keys: () => [...hits.keys()],
		consumeAll,
		async consume(key: string, maxRequests: number, windowSeconds: number) {
			const [result] = await consumeAll([{ key, maxRequests, windowSeconds }]);
			return result!;
		},
	};
};

class BuyerRouteFakeStore {
	sessions = new Map<string, FakeSessionRow>();
	invoices = new Map<string, FakeInvoiceRow>();
	paymentIntents = new Map<string, FakePaymentIntentRow>();
	paymentMethods = new Map<string, FakePaymentMethodPayer>();
	prices = new Map<string, FakePriceRow>();
	testClocks = new Map<string, { id: string; frozen_time: number }>();
	priceCurrencyOptions: Array<{ price_id: string; currency: Currency }> = [];
	sessionCurrencyOverride = new Map<string, Currency>();
	queuedJobs: QueuedJob[] = [];
	seq = 0;
	onConfirm?: (
		intentId: string,
		prepared?: FakePreparedAttempt,
	) => Promise<string | void>;

	constructor() {
		const createdAt = Math.floor(Date.now() / 1000);
		this.prices.set(PRICE_ID, {
			id: PRICE_ID,
			product_id: "prod_pro_1",
			currency: Currency.KES,
			unit_amount: 150_000,
			type: Price.ONE_TIME,
			active: true,
			deleted: false,
		});
		this.sessions.set(SESSION_TOKEN, {
			id: SESSION_ID,
			object: "checkout_session",
			status: CheckoutSessionStatus.OPEN,
			mode: CheckoutSessionMode.PAYMENT,
			customer_id: "cus_secret_1",
			customer_email: CUSTOMER_EMAIL,
			test_clock_id: null,
			payment_intent_id: null,
			subscription_id: null,
			public_token: SESSION_TOKEN,
			checkout_link: {
				token: SESSION_TOKEN,
				path: "/checkout",
				url: `https://shop.acme.test/checkout/${SESSION_TOKEN}`,
			},
			url: `https://shop.acme.test/checkout/${SESSION_TOKEN}`,
			success_url: "/success",
			cancel_url: "/cancel",
			allow_promotion_codes: false,
			discounts: [],
			discount_id: null,
			promotion_code_id: null,
			amount_subtotal: 150_000,
			amount_discount: 0,
			amount_tax: 0,
			amount_total: 150_000,
			currency: Currency.KES,
			alternate_currencies: [],
			trial_period_days: null,
			completed_at: null,
			expires_at: createdAt + 3600,
			created_at: createdAt,
			updated_at: createdAt,
			metadata: { _senly_internal: "secret", order_ref: "ord_1" },
			line_items: [
				{
					id: 1,
					object: "checkout_session_line_item",
					session_id: SESSION_ID,
					price_id: PRICE_ID,
					quantity: 1,
					created_at: createdAt,
				},
			],
		});
		this.invoices.set(INVOICE_TOKEN, {
			id: "in_invoice_1",
			number: "INV-000001",
			customer_id: "cus_secret_1",
			status: InvoiceStatus.OPEN,
			subtotal: 150_000,
			discount: 0,
			tax: 0,
			total: 150_000,
			amount_subtotal: 150_000,
			amount_discount: 0,
			amount_tax: 0,
			amount_due: 150_000,
			currency: Currency.KES,
			description: "Pro Plan Invoice",
			subscription_id: null,
			payment_intent_id: null,
			payment_token: INVOICE_TOKEN,
			test_clock_id: null,
			lines: [
				{
					description: "Pro Plan",
					quantity: 1,
					unit_amount: 150_000,
					amount: 150_000,
				},
			],
		});
	}

	async findCheckoutSessionByPublicToken(token: string) {
		return this.sessions.get(token) ?? null;
	}

	async findCheckoutSessionById(id: string) {
		return (
			[...this.sessions.values()].find((session) => session.id === id) ?? null
		);
	}

	async findAgentOrderByCheckoutSessionId() {
		return null;
	}

	async findCheckoutSessionInternalMetadata() {
		return null;
	}

	async priceCheckoutSessionLineItems() {
		const currency =
			this.sessionCurrencyOverride.get(SESSION_ID) ?? Currency.KES;
		return [
			{
				price_id: PRICE_ID,
				product_id: "prod_pro_1",
				description: "Pro Plan",
				quantity: 1,
				unit_amount: 150_000,
				price_amount: 150_000,
				amount: 150_000,
				tax_amount: 0,
				tax_rate: 0,
				tax_behavior: "EXCLUSIVE",
				currency,
				type: Price.ONE_TIME,
				trial_period_days: null,
			},
		];
	}

	async findTestClockById(id: string) {
		return this.testClocks.get(id) ?? null;
	}

	async findPaymentReceiptById(id: string) {
		return {
			id,
			provider_transaction_id: id,
			metadata: { provider_receipt_number: id },
		};
	}

	async findPriceById(id: string) {
		return this.prices.get(id) ?? null;
	}

	async findCustomerById(id: string) {
		return {
			id,
			email: CUSTOMER_EMAIL,
			first_name: "Amina",
			last_name: "Wanjiru",
			phone_number: BUYER_PHONE,
		};
	}

	async findInvoiceByPaymentToken(token: string) {
		return this.invoices.get(token) ?? null;
	}

	async findInvoiceById(id: string) {
		return (
			[...this.invoices.values()].find((invoice) => invoice.id === id) ?? null
		);
	}

	async lockInvoiceWithOwners() {}

	async lockCheckoutSession(id: string) {
		return this.findCheckoutSessionById(id);
	}

	async lockPaymentIntent() {}

	async findPaymentIntentById(id: string) {
		return this.paymentIntents.get(id) ?? null;
	}

	async findPaymentMethodById(id: string) {
		return this.paymentMethods.get(id) ?? null;
	}

	async findPaymentMethodPayer(id: string) {
		return this.paymentMethods.get(id) ?? null;
	}

	async findPaymentIntentsByInvoice(invoiceId: string) {
		return [...this.paymentIntents.values()].filter(
			(intent) => intent.invoice_id === invoiceId,
		);
	}

	async createPaymentIntent(input: Partial<FakePaymentIntentRow>) {
		const id = `pi_buyer_${++this.seq}`;
		const intent: FakePaymentIntentRow = {
			id,
			status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
			provider: "daraja",
			provider_account_id: "174379",
			test_clock_id: null,
			...input,
		};
		this.paymentIntents.set(id, intent);
		return intent;
	}

	async updatePaymentIntent(id: string, data: Partial<FakePaymentIntentRow>) {
		const intent = this.paymentIntents.get(id);
		if (!intent) return null;
		const updated: FakePaymentIntentRow = { ...intent, ...data };
		this.paymentIntents.set(id, updated);
		return updated;
	}

	async updatePaymentIntentStatusIfCurrent(
		id: string,
		currentStatuses: string[],
		data: Partial<FakePaymentIntentRow>,
	) {
		const intent = this.paymentIntents.get(id);
		if (!intent || !currentStatuses.includes(intent.status)) {
			return null;
		}
		const updated: FakePaymentIntentRow = { ...intent, ...data };
		this.paymentIntents.set(id, updated);
		return updated;
	}

	async confirmPaymentIntent(
		id: string,
		data?: { phone_number?: string },
		options?: { prepared?: FakePreparedAttempt },
	) {
		const intent = this.paymentIntents.get(id);
		if (!intent) return null;
		const confirmed: FakePaymentIntentRow = {
			...intent,
			status: PaymentIntentStatus.PROCESSING,
		};
		if (data?.phone_number !== undefined) {
			confirmed.phone_number = data.phone_number;
		} else if (
			options?.prepared?.payer_type === "phone" &&
			options.prepared.payer_identifier
		) {
			confirmed.phone_number = options.prepared.payer_identifier;
		}
		this.paymentIntents.set(id, confirmed);
		const attemptId = await this.onConfirm?.(id, options?.prepared);
		if (attemptId) {
			confirmed.latest_attempt = { id: attemptId };
		}
		return confirmed;
	}

	async updateCheckoutSession(id: string, data: Partial<FakeSessionRow>) {
		for (const [token, session] of this.sessions) {
			if (session.id === id) {
				const updated: FakeSessionRow = { ...session, ...data };
				this.sessions.set(token, updated);
				return updated;
			}
		}
		return null;
	}

	async linkCheckoutSessionPaymentIntent(
		id: string,
		_previousIntentId: string | null,
		_discountIds: string[],
		paymentIntentId: string,
		patch?: Partial<FakeSessionRow>,
	) {
		for (const [token, session] of this.sessions) {
			if (session.id === id) {
				const updated: FakeSessionRow = {
					...session,
					...patch,
					payment_intent_id: paymentIntentId,
				};
				this.sessions.set(token, updated);
				return updated;
			}
		}
		return null;
	}

	async updateInvoice(id: string, data: Partial<FakeInvoiceRow>) {
		for (const [token, invoice] of this.invoices) {
			if (invoice.id === id) {
				this.invoices.set(token, { ...invoice, ...data });
			}
		}
	}

	async createEvent(input: { type: string }) {
		return { id: `evt_${++this.seq}`, ...input };
	}

	async createAuditLog() {}
}

type MemoryIdempotencyRow = {
	id: string;
	scope: string;
	key: string;
	request_hash: string;
	status: "pending" | "completed" | "failed";
	response_body: unknown;
	response_status: number | null;
	locked_until: number;
	expires_at: number;
	created_at: number;
};

const createMemoryIdempotencyMethods = () => {
	const records = new Map<string, MemoryIdempotencyRow>();
	let nextId = 0;
	const keyOf = (scope: string, key: string) => `${scope}\u0000${key}`;
	const toUnixSeconds = (value: Date | number) =>
		value instanceof Date
			? Math.floor(value.getTime() / 1000)
			: value > 10_000_000_000
				? Math.floor(value / 1000)
				: value;
	return {
		records,
		async findIdempotencyRecord(scope: string, key: string) {
			return records.get(keyOf(scope, key)) ?? null;
		},
		async createIdempotencyRecord(input: {
			scope: string;
			key: string;
			request_hash: string;
			status: "pending" | "completed" | "failed";
			locked_until: Date | number;
			expires_at: Date | number;
		}) {
			const k = keyOf(input.scope, input.key);
			if (records.has(k)) {
				const err = Object.assign(new Error("duplicate key value"), {
					code: "23505",
				});
				throw err;
			}
			const lockedUntil =
				input.locked_until instanceof Date
					? input.locked_until.getTime()
					: input.locked_until;
			const expiresAt = toUnixSeconds(input.expires_at);
			const row: MemoryIdempotencyRow = {
				id: `idem_${++nextId}`,
				scope: input.scope,
				key: input.key,
				request_hash: input.request_hash,
				status: input.status,
				response_body: null,
				response_status: null,
				locked_until: lockedUntil,
				expires_at: expiresAt,
				created_at: Math.floor(Date.now() / 1000),
			};
			records.set(k, row);
			return row;
		},
		async updateIdempotencyRecordIfCurrent(
			id: string,
			expectedLockToken: Date | number,
			patch: Partial<
				Omit<MemoryIdempotencyRow, "locked_until" | "expires_at"> & {
					locked_until?: Date | number | null;
					expires_at?: Date | number;
				}
			>,
		) {
			const expectedMs =
				expectedLockToken instanceof Date
					? expectedLockToken.getTime()
					: expectedLockToken;
			for (const [k, row] of records) {
				if (row.id === id && row.locked_until === expectedMs) {
					const updated: MemoryIdempotencyRow = {
						...row,
						...patch,
						locked_until:
							patch.locked_until instanceof Date
								? patch.locked_until.getTime()
								: patch.locked_until === null
									? 0
									: (patch.locked_until ?? row.locked_until),
						expires_at:
							patch.expires_at !== undefined
								? toUnixSeconds(patch.expires_at)
								: row.expires_at,
					};
					records.set(k, updated);
					return updated;
				}
			}
			return null;
		},
		async deleteIdempotencyRecordIfCurrent(
			id: string,
			expectedLockToken: Date | number,
		) {
			const expectedMs =
				expectedLockToken instanceof Date
					? expectedLockToken.getTime()
					: expectedLockToken;
			for (const [k, row] of records) {
				if (row.id === id && row.locked_until === expectedMs) {
					records.delete(k);
					return true;
				}
			}
			return false;
		},
		async reclaimUnreplayableIdempotencyRecord() {
			return null;
		},
	};
};

let store: BuyerRouteFakeStore;
let memoryRedis: ReturnType<typeof createMemoryRedis>;
let claimStore: ReturnType<typeof withInitiationClaim<BuyerRouteFakeStore>>;
let context: PaymentContext;
let handler: (request: Request) => Promise<Response>;
let serverOnlyPaths: Set<string>;

const buyerRegistry = () => {
	const registered = createTestPaymentRegistry();
	return new ProviderRegistry(null, {}, registered.configured).register(
		registered.adapter("daraja"),
	);
};
let uninstall: () => void;
beforeEach(() => {
	uninstall = installCatalog({
		providers: { daraja: testDarajaProvider(darajaFixtureEnv()) },
		transfers: [],
		mode: "test",
	});
	resetRedis();
	store = new BuyerRouteFakeStore();
	memoryRedis = createMemoryRedis();
	initializeRedis(partialFake<RedisClient>(memoryRedis));
	claimStore = Object.setPrototypeOf(
		withInitiationClaim(store),
		BuyerRouteFakeStore.prototype,
	);
	claimStore.onConfirm = async (intentId: string, prepared) => {
		if (prepared?.flow === "PAYER_TRANSFER") {
			const created = await claimStore.createPaymentAttempt({
				payment_intent_id: intentId,
				provider: String(prepared.provider ?? "evm"),
				network: String(prepared.network ?? "base"),
				flow: "PAYER_TRANSFER",
				status: "PENDING",
				amount: store.paymentIntents.get(intentId)?.amount ?? 150_000,
				currency: store.paymentIntents.get(intentId)?.currency ?? Currency.USD,
				asset_id: String(prepared.asset_id ?? "usdc"),
				asset_symbol: String(prepared.asset_symbol ?? "USDC"),
				asset_decimals: Number(prepared.asset_decimals ?? 6),
				asset_unit: String(prepared.asset_unit ?? "USD"),
				asset_amount: prepared.asset_amount ?? 1_000_000n,
				account: String(prepared.account ?? ""),
				watch_until: new Date(Date.now() + 2_700_000),
				next_action:
					prepared.next_action?.type === "send_transfer"
						? {
								type: "send_transfer",
								network: prepared.next_action.network,
								asset_id: prepared.next_action.assetId,
								recipient: prepared.next_action.recipient,
								amount: prepared.next_action.amount.toString(),
								payment_uri: prepared.next_action.paymentUri,
								reference: prepared.next_action.reference,
								expires_at: null,
							}
						: null,
			});
			return created.id;
		}
		await claimStore.openPromptRound(intentId);
		return claimStore.paymentAttempts.at(-1)?.id;
	};

	context = partialFake<PaymentContext>({
		appName: "Acme",
		baseURL: BASE,
		tunnelURL: "",
		version: "2026-11-26",
		secret: "whsec_buyer_routes_test",
		plugins: [],
		pluginEvents: {},
		pluginNamespaces: {},
		paymentRegistry: buyerRegistry(),
		internalAdapter: asInternalAdapter(claimStore),
		internalQueues: partialFake<PaymentContext["internalQueues"]>({
			payment: {
				async add(_name: string, job: QueuedJob) {
					store.queuedJobs.push(job);
					return {};
				},
			},
		}),
		runtimeEvents: partialFake<PaymentContext["runtimeEvents"]>({
			emit: <T>(value: T) => value,
		}),
		adapter: partialFake<PaymentContext["adapter"]>({
			findMany: async ({ model }: { model: string }) => {
				if (model === "prices") {
					return [...store.prices.values()].map((row) => ({
						id: row.id.replace(/^price_/, ""),
						currency: row.currency,
					}));
				}
				if (model === "price_currency_options") {
					return store.priceCurrencyOptions;
				}
				return [];
			},
			findOne: async () => null,
			transaction: fakeTransactionAdapter.transaction,
		}),
		logger: partialFake<PaymentContext["logger"]>({
			logWarning: () => {},
			info: () => {},
			warn: () => {},
			error: () => {},
		}),
		options: partialFake<PaymentContext["options"]>({
			appName: "Acme",
			baseURL: "https://api.acme.test",
			basePath: "/api/billing",
			version: "2026-11-26",
			redis: partialFake<RedisClient>(memoryRedis),
			rateLimit: { enabled: true },
		}),
	});

	handler = router(context, { routeServerOnly: "all" }).handler;
	serverOnlyPaths = new Set(
		Object.values(getRouterEndpoints(context))
			.filter(
				(value): value is RoutedEndpoint =>
					value instanceof Function && "path" in value && "options" in value,
			)
			.filter((endpoint) => endpoint.options.metadata?.SERVER_ONLY === true)
			.map((endpoint) => endpoint.path),
	);
});

afterEach(() => {
	uninstall();
	resetRedis();
});

describe("buyer token routes and checkout client end-to-end", () => {
	test("completes a full KES 1,500 payment through createCheckoutClient with zero requests to any server-only path", async () => {
		const requestLog: Array<{ method: string; pathname: string }> = [];
		const loggedFetch = async (input: string, init?: RequestInit) => {
			expect(init?.credentials).toBe("omit");
			const request = new Request(input, init);
			const url = new URL(request.url);
			requestLog.push({ method: request.method, pathname: url.pathname });
			return handler(request);
		};

		const client = createCheckoutClient({
			apiURL: BASE,
			token: SESSION_TOKEN,
			fetch: loggedFetch,
		});

		await new Promise((resolve) => setTimeout(resolve, 20));
		const loaded = client.getSnapshot();
		expect(loaded.currency).toBe("KES");
		expect(loaded.totals).toEqual({
			currency: "KES",
			subtotal: 150_000,
			discount: 0,
			tax: 0,
			total: 150_000,
			lineItems: [
				{
					priceId: PRICE_ID,
					description: "Pro Plan",
					quantity: 1,
					unitAmount: 150_000,
					amount: 150_000,
					discountAmount: 0,
					taxAmount: 0,
				},
			],
		});
		expect(loaded.options.status).toBe("ready");
		expect(loaded.options.value).toEqual([
			{
				type: "mobile_money",
				currency: "KES",
				networks: [{ id: "mpesa", name: "M-PESA" }],
			},
		]);

		const payResult = await client.transport.pay(
			{
				selection: {
					type: "mobile_money",
					network: "mpesa",
					channel: "prompt",
					phone: "0712 345 678",
				},
				idempotencyKey: "idem_kes_1500_1",
			},
			new AbortController().signal,
		);
		expect(payResult).toEqual({ nextAction: { type: "approve_on_phone" } });

		const firstPoll = await client.transport.attempt(
			new AbortController().signal,
		);
		expect(firstPoll).toMatchObject({
			type: "mobile_money",
			stage: "awaiting_approval",
			network: "mpesa",
			reference: null,
		});
		expect(JSON.stringify(firstPoll)).not.toContain("712345678");
		expect(JSON.stringify(firstPoll)).not.toContain('"payer"');

		const [attemptRecord] = claimStore.paymentAttempts;
		expect(attemptRecord).toBeDefined();
		await claimStore.updatePaymentAttemptStatusIfCurrent(
			String(attemptRecord?.id),
			["STARTED", "PENDING"],
			{
				status: "SUCCEEDED",
				receipt_id: "QAB1234567",
			},
		);

		const settledPoll = await client.transport.attempt(
			new AbortController().signal,
		);
		expect(settledPoll).toEqual({
			type: "mobile_money",
			id: String(attemptRecord?.id),
			stage: "succeeded",
			network: "mpesa",
			reference: "QAB1234567",
			expiresAt: null,
			serverTime: expect.any(String),
		});

		expect(requestLog.length).toBeGreaterThanOrEqual(4);
		for (const entry of requestLog) {
			expect(
				entry.pathname.startsWith(
					`/api/billing/checkout/sessions/public/${SESSION_TOKEN}/`,
				),
				`unexpected non-buyer path ${entry.method} ${entry.pathname}`,
			).toBe(true);
			const stripped = entry.pathname.replace(/^\/api\/billing/, "");
			expect(serverOnlyPaths.has(stripped)).toBe(false);
		}

		client.destroy();
	});

	test("removes GET /pay/:token/status so it answers 404", async () => {
		const response = await handler(
			new Request(`${BASE}/pay/${INVOICE_TOKEN}/status`, { method: "GET" }),
		);
		expect(response.status).toBe(404);
		expect(response.headers.get("Cache-Control")).toContain("no-store");
	});

	test("answers 404 to every prove_payer path on the pay token and checkout session routes", async () => {
		const paths = [
			`/pay/${INVOICE_TOKEN}/prove_payer`,
			`/pay/${INVOICE_TOKEN}/attempt/prove_payer`,
			`/checkout/sessions/public/${SESSION_TOKEN}/prove_payer`,
			`/checkout/sessions/public/${SESSION_TOKEN}/attempt/prove_payer`,
		];
		for (const path of paths) {
			const read = await handler(
				new Request(`${BASE}${path}`, { method: "GET" }),
			);
			expect(read.status, `GET ${path}`).toBe(404);
			const write = await handler(
				new Request(`${BASE}${path}`, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ signature: "0x00", message: "x" }),
				}),
			);
			expect(write.status, `POST ${path}`).toBe(404);
		}
	});

	test("returns ETag, 304 Not Modified on matching If-None-Match, enforces per-attempt poll limit, and omits payer.value", async () => {
		const paid = await handler(
			new Request(`${BASE}/pay/${INVOICE_TOKEN}`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ phone_number: BUYER_PHONE }),
			}),
		);
		expect(paid.status).toBe(202);
		expect(paid.headers.get("Cache-Control")).toContain("no-store");
		const paidText = await paid.text();
		expect(paidText).not.toContain("712345678");
		expect(paidText).not.toContain('"payer"');
		expect(JSON.parse(paidText)).toMatchObject({
			object: "payment_attempt",
			status: "pending",
			payment_attempt: {
				type: "mobile_money",
				stage: "awaiting_approval",
				network: "mpesa",
				reference: null,
			},
		});

		const first = await handler(
			new Request(`${BASE}/pay/${INVOICE_TOKEN}/attempt`),
		);
		expect(first.status).toBe(200);
		expect(first.headers.get("Cache-Control")).toContain("no-store");
		const etag = first.headers.get("ETag");
		expect(etag).toMatch(/^W\/"[a-f0-9]+"$/);
		const firstBody = await first.text();
		expect(firstBody).not.toContain("712345678");
		expect(firstBody).not.toContain('"payer"');
		expect(firstBody).not.toContain('"provider"');

		const cached = await handler(
			new Request(`${BASE}/pay/${INVOICE_TOKEN}/attempt`, {
				headers: { "If-None-Match": etag! },
			}),
		);
		expect(cached.status).toBe(304);
		expect(cached.headers.get("ETag")).toBe(etag);
		expect(cached.headers.get("Cache-Control")).toContain("no-store");

		let status = 200;
		for (let i = 3; i <= BUYER_ATTEMPT_POLL_LIMIT.maxRequests; i += 1) {
			const res = await handler(
				new Request(`${BASE}/pay/${INVOICE_TOKEN}/attempt`, {
					headers: { "If-None-Match": etag! },
				}),
			);
			status = res.status;
			expect(status).toBe(304);
		}
		const limited = await handler(
			new Request(`${BASE}/pay/${INVOICE_TOKEN}/attempt`),
		);
		expect(limited.status).toBe(429);
		expect(limited.headers.get("Cache-Control")).toContain("no-store");
		expect(limited.headers.get("X-RateLimit-Limit")).toBe(
			String(BUYER_ATTEMPT_POLL_LIMIT.maxRequests),
		);
		expect(limited.headers.get("X-RateLimit-Remaining")).toBe("0");
		expect(Number(limited.headers.get("X-RateLimit-Reset"))).toBeGreaterThan(0);
		expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0);
		expect(Number(limited.headers.get("Retry-After"))).toBeLessThanOrEqual(60);
	});

	test("report_transaction ignores PUSH_PROMPT attempts, mutates only PAYER_TRANSFER attempts, clears hint_checked_at, never leaks raw tokens to Redis, and keeps one monotonic bucket", async () => {
		const payRes = await handler(
			new Request(`${BASE}/checkout/sessions/public/${SESSION_TOKEN}/pay`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					selection: {
						type: "mobile_money",
						network: "mpesa",
						channel: "prompt",
						phone: "0712345678",
					},
				}),
			}),
		);
		expect(payRes.status).toBe(202);
		// SAFETY: status 202 pay response always includes the payment_attempt envelope asserted above.
		const payJson = (await payRes.json()) as PayAttemptEnvelope;
		const stkAttemptId = payJson.payment_attempt.id;
		const jobsBefore = store.queuedJobs.length;

		const unknownToken = "cs_pub_unknown_secret_token_99";
		const unknownTokenRes = await handler(
			new Request(
				`${BASE}/checkout/sessions/public/${unknownToken}/attempt/report_transaction`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						attempt_id: stkAttemptId,
						tx_id: "0xdeadbeef",
					}),
				},
			),
		);
		expect(unknownTokenRes.status).toBe(202);
		expect(unknownTokenRes.headers.get("Cache-Control")).toContain("no-store");
		const unknownBody = await unknownTokenRes.json();

		const stkReportRes = await handler(
			new Request(
				`${BASE}/checkout/sessions/public/${SESSION_TOKEN}/attempt/report_transaction`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						attempt_id: stkAttemptId,
						tx_id: "0xstk_ignored",
					}),
				},
			),
		);
		expect(stkReportRes.status).toBe(202);
		expect(await stkReportRes.json()).toEqual(unknownBody);
		expect(
			claimStore.paymentAttempts.find((row) => row.id === stkAttemptId)
				?.hint_reference,
		).toBeNull();
		expect(store.queuedJobs.length).toBe(jobsBefore);

		const session = store.sessions.get(SESSION_TOKEN)!;
		const transferAttemptId = "att_payer_transfer_1";
		claimStore.paymentAttempts.push(
			partialFake<PaymentAttemptRecord>({
				id: transferAttemptId,
				payment_intent_id: session.payment_intent_id!,
				provider: "evm",
				network: "base",
				flow: "PAYER_TRANSFER",
				status: "PENDING",
				payer_type: null,
				payer_identifier: null,
				provider_reference: null,
				hint_reference: "0xold_wrong_tx",
				hint_checked_at: new Date("2026-11-27T00:00:00.000Z"),
				receipt_id: null,
				next_action: {
					type: "payer_transfer",
					asset: "USDC",
					amount: "1000000",
					remaining: "1000000",
					decimals: 6,
					address: "0x8ba1f109551bD432803012645Ac136ddd64DBA72",
					payment_uri: null,
					expires_at: "2030-01-01T00:15:00.000Z",
				},
				last_error: null,
				raw: null,
				sent_at: null,
				checked_at: null,
				reconciliation_required_at: null,
				next_check_at: null,
				created_at: new Date(),
				updated_at: new Date(),
			}),
		);

		const remainingValues: number[] = [
			Number(stkReportRes.headers.get("X-RateLimit-Remaining")),
		];

		const mismatchRes = await handler(
			new Request(
				`${BASE}/checkout/sessions/public/${SESSION_TOKEN}/attempt/report_transaction`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						attempt_id: "att_other_999",
						tx_id: "0xdeadbeef",
					}),
				},
			),
		);
		expect(mismatchRes.status).toBe(202);
		expect(await mismatchRes.json()).toEqual(unknownBody);
		remainingValues.push(
			Number(mismatchRes.headers.get("X-RateLimit-Remaining")),
		);

		const matchRes = await handler(
			new Request(
				`${BASE}/checkout/sessions/public/${SESSION_TOKEN}/attempt/report_transaction`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						attempt_id: transferAttemptId,
						tx_id: "0x1234abcd",
					}),
				},
			),
		);
		expect(matchRes.status).toBe(202);
		expect(await matchRes.json()).toEqual(unknownBody);
		remainingValues.push(Number(matchRes.headers.get("X-RateLimit-Remaining")));
		expect(remainingValues).toEqual([
			BUYER_REPORT_TRANSACTION_LIMIT.maxRequests - 1,
			BUYER_REPORT_TRANSACTION_LIMIT.maxRequests - 2,
			BUYER_REPORT_TRANSACTION_LIMIT.maxRequests - 3,
		]);

		const updatedTransfer = claimStore.paymentAttempts.find(
			(row) => row.id === transferAttemptId,
		);
		expect(updatedTransfer?.hint_reference).toBe("0x1234abcd");
		expect(updatedTransfer?.hint_checked_at).toBeNull();
		expect(
			store.queuedJobs.some(
				(job) =>
					job.type === "attempt_check" &&
					job.data.attempt_id === transferAttemptId,
			),
		).toBe(true);

		for (const redisKey of memoryRedis.keys()) {
			expect(redisKey).not.toContain(unknownToken);
			expect(redisKey).not.toContain(SESSION_TOKEN);
		}

		for (let i = 3; i < BUYER_REPORT_TRANSACTION_LIMIT.maxRequests; i += 1) {
			const res = await handler(
				new Request(
					`${BASE}/checkout/sessions/public/${SESSION_TOKEN}/attempt/report_transaction`,
					{
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({
							attempt_id: transferAttemptId,
							tx_id: `0xtx${i}`,
						}),
					},
				),
			);
			expect(res.status).toBe(202);
		}
		const throttled = await handler(
			new Request(
				`${BASE}/checkout/sessions/public/${SESSION_TOKEN}/attempt/report_transaction`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						attempt_id: transferAttemptId,
						tx_id: "0xoverflow",
					}),
				},
			),
		);
		expect(throttled.status).toBe(429);
		expect(throttled.headers.get("Cache-Control")).toContain("no-store");
		expect(throttled.headers.get("X-RateLimit-Limit")).toBe(
			String(BUYER_REPORT_TRANSACTION_LIMIT.maxRequests),
		);
		expect(throttled.headers.get("X-RateLimit-Remaining")).toBe("0");
		expect(Number(throttled.headers.get("X-RateLimit-Reset"))).toBeGreaterThan(
			0,
		);
		expect(Number(throttled.headers.get("Retry-After"))).toBeGreaterThan(0);
		expect(Number(throttled.headers.get("Retry-After"))).toBeLessThanOrEqual(
			60,
		);
	});

	test("GET /pay/:token/attempt respects the invoice test clock for server_time and expires_at", async () => {
		const clockId = "tclk_pay_attempt_1";
		const frozenTime = new Date("2030-05-01T12:30:00.000Z");
		store.testClocks.set(clockId, {
			id: clockId,
			frozen_time: Math.floor(frozenTime.getTime() / 1000),
		});
		const invoice = store.invoices.get(INVOICE_TOKEN)!;
		invoice.test_clock_id = clockId;
		invoice.payment_intent_id = "pi_clocked_1";
		claimStore.paymentAttempts.push(
			partialFake<PaymentAttemptRecord>({
				id: "att_clocked_sc_1",
				payment_intent_id: "pi_clocked_1",
				provider: "evm",
				network: "base",
				account: "0x8ba1f109551bD432803012645Ac136ddd64DBA72",
				flow: "PAYER_TRANSFER",
				status: "PENDING",
				payer_type: null,
				payer_identifier: null,
				provider_reference: null,
				hint_reference: null,
				hint_checked_at: null,
				receipt_id: null,
				asset_symbol: "USDC",
				asset_decimals: 6,
				asset_amount: 1_000_000n,
				asset_amount_received: 0n,
				expires_at: new Date("2030-05-01T12:15:00.000Z"),
				next_action: null,
				last_error: null,
				raw: null,
				sent_at: null,
				checked_at: null,
				reconciliation_required_at: null,
				next_check_at: null,
				created_at: new Date("2030-05-01T12:00:00.000Z"),
				updated_at: new Date("2030-05-01T12:00:00.000Z"),
			}),
		);

		const res = await handler(
			new Request(`${BASE}/pay/${INVOICE_TOKEN}/attempt`),
		);
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({
			object: "payment_attempt_view",
			payment_attempt: {
				type: "stablecoin",
				id: "att_clocked_sc_1",
				stage: "expired",
				server_time: frozenTime.toISOString(),
			},
		});
	});

	test("GET /checkout/sessions/public/:token/payment_options uses session.alternate_currencies when switched to an alternate currency", async () => {
		const session = store.sessions.get(SESSION_TOKEN)!;
		session.currency = Currency.USD;
		session.alternate_currencies = [Currency.KES];
		store.sessionCurrencyOverride.set(SESSION_ID, Currency.USD);
		const res = await handler(
			new Request(
				`${BASE}/checkout/sessions/public/${SESSION_TOKEN}/payment_options`,
			),
		);
		expect(res.status).toBe(200);
		const text = await res.text();
		expect(text).not.toContain('"payer"');
		expect(text).not.toContain("712345678");
		expect(JSON.parse(text)).toMatchObject({
			object: "payment_options",
			currency: "USD",
			options: [
				{
					type: "mobile_money",
					currency: "KES",
					networks: [{ id: "mpesa", name: "M-PESA" }],
				},
			],
		});
	});

	test("returns only the minimal status object on public reads of COMPLETE or EXPIRED sessions and 410 on payment_options", async () => {
		const openRes = await handler(
			new Request(`${BASE}/checkout/sessions/public/${SESSION_TOKEN}`),
		);
		expect(openRes.status).toBe(200);
		expect(openRes.headers.get("Cache-Control")).toContain("no-store");
		const openJson = await openRes.json();
		for (const forbidden of [
			"customer_email",
			"test_clock_id",
			"customer_id",
			"payment_intent_id",
			"metadata",
			"payer",
		]) {
			expect(openJson).not.toHaveProperty(forbidden);
		}
		expect(JSON.stringify(openJson)).not.toContain(CUSTOMER_EMAIL);
		expect(JSON.stringify(openJson)).not.toContain("712345678");

		for (const terminal of [
			CheckoutSessionStatus.COMPLETE,
			CheckoutSessionStatus.EXPIRED,
		]) {
			await store.updateCheckoutSession(SESSION_ID, { status: terminal });
			const res = await handler(
				new Request(`${BASE}/checkout/sessions/public/${SESSION_TOKEN}`),
			);
			expect(res.status).toBe(200);
			expect(res.headers.get("Cache-Control")).toContain("no-store");
			expect(await res.json()).toEqual({
				object: "checkout_session",
				status: terminal,
			});

			const optionsRes = await handler(
				new Request(
					`${BASE}/checkout/sessions/public/${SESSION_TOKEN}/payment_options`,
				),
			);
			expect(optionsRes.status).toBe(410);
			expect(optionsRes.headers.get("Cache-Control")).toContain("no-store");
		}
	});

	test("caps line_items on checkout session create and rejects > 100 items with 400", async () => {
		const lineItems = Array.from({ length: 101 }, (_, index) => ({
			price_id: `price_${index}`,
			quantity: 1,
		}));
		const response = await handler(
			new Request(`${BASE}/checkout/sessions`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					mode: "PAYMENT",
					customer_id: "cus_secret_1",
					success_url: "https://shop.acme.test/success",
					cancel_url: "https://shop.acme.test/cancel",
					line_items: lineItems,
				}),
			}),
		);
		expect(response.status).toBe(400);
		// SAFETY: status 400 responses from the router follow the error envelope containing error.code.
		const json = (await response.json()) as ErrorCodeEnvelope;
		expect(json.error.code).toBe("VALIDATION_ERROR");
	});

	test("GET /pay/:token/payment_options returns buyer-safe options and invoice totals without provider or payer.value", async () => {
		const res = await handler(
			new Request(`${BASE}/pay/${INVOICE_TOKEN}/payment_options`),
		);
		expect(res.status).toBe(200);
		expect(res.headers.get("Cache-Control")).toContain("no-store");
		const text = await res.text();
		expect(text).not.toContain('"provider"');
		expect(text).not.toContain('"payer"');
		expect(text).not.toContain("712345678");
		expect(text).not.toContain(CUSTOMER_EMAIL);
		expect(JSON.parse(text)).toMatchObject({
			object: "payment_options",
			currency: "KES",
			amount_total: 150_000,
			options: [
				{
					type: "mobile_money",
					currency: "KES",
					networks: [{ id: "mpesa", name: "M-PESA" }],
				},
			],
		});
	});

	test("receipt and customer credit-note PDFs omit customer_email and raw phone numbers", () => {
		const invoice = partialFake<InvoiceResponse>({
			id: "in_pdf_1",
			object: "invoice",
			number: "INV-000042",
			status: InvoiceStatus.PAID,
			currency: Currency.KES,
			customer_id: "cus_pdf_1",
			customer_name: "Amina Wanjiru",
			customer_email: CUSTOMER_EMAIL,
			customer_phone: BUYER_PHONE,
			subtotal: 150_000,
			discount: 0,
			tax: 0,
			total: 150_000,
			amount_paid: 150_000,
			amount_due: 0,
			balance_applied: 0,
			created_at: 1_760_000_000,
			finalized_at: 1_760_000_000,
			paid_at: 1_760_000_100,
			due_date: null,
			lines: [
				{
					description: "Pro Plan",
					quantity: 1,
					unit_amount: 150_000,
					amount: 150_000,
					period: { start: null, end: null },
				},
			],
		});

		const receiptPdf = new TextDecoder("latin1").decode(
			renderInvoiceDocument({
				kind: "receipt",
				seller: { name: "Acme" },
				invoice,
				payments: [],
				timeZone: "Africa/Nairobi",
			}),
		);
		expect(receiptPdf).toContain("(Amina Wanjiru)");
		expect(receiptPdf).toContain("(07••••5678)");
		expect(receiptPdf).not.toContain(CUSTOMER_EMAIL);
		expect(receiptPdf).not.toContain("712345678");

		const creditNote = partialFake<CreditNoteResponse>({
			id: "cn_pdf_1",
			object: "credit_note",
			number: "CN-000007",
			invoice_id: "in_pdf_1",
			status: CreditNoteStatus.ISSUED,
			reason: CreditNoteReason.ORDER_CHANGE,
			outcome: CreditNoteOutcome.CUSTOMER_BALANCE,
			currency: Currency.KES,
			amount: 50_000,
			tax: 0,
			memo: null,
			created_at: 1_760_000_200,
			lines: [{ description: "Partial adjustment", amount: 50_000 }],
		});

		const creditNotePdf = new TextDecoder("latin1").decode(
			renderCreditNoteDocument({
				audience: "customer",
				seller: { name: "Acme" },
				creditNote,
				invoice,
				timeZone: "Africa/Nairobi",
			}),
		);
		expect(creditNotePdf).toContain("(Amina Wanjiru)");
		expect(creditNotePdf).toContain("(07••••5678)");
		expect(creditNotePdf).not.toContain(CUSTOMER_EMAIL);
		expect(creditNotePdf).not.toContain("712345678");
	});

	test("GET /pay/:token omits phone fields and payer.value, carries currency beside every amount, includes payments, and sets Cache-Control: no-store", async () => {
		const settledIntent = await store.createPaymentIntent({
			invoice_id: "in_invoice_1",
			status: PaymentIntentStatus.SUCCEEDED,
			amount: 50_000,
			currency: Currency.KES,
			phone_number: BUYER_PHONE,
		});
		claimStore.paymentAttempts.push(
			partialFake<PaymentAttemptRecord>({
				id: "pat_settled_1",
				payment_intent_id: settledIntent.id,
				provider: "daraja",
				network: "mpesa",
				flow: "PUSH_PROMPT",
				status: "SUCCEEDED",
				payer_type: "phone",
				payer_identifier: BUYER_PHONE,
				raw: { provider_receipt_number: "SGH7X2K9QZ" },
			}),
		);

		const res = await handler(new Request(`${BASE}/pay/${INVOICE_TOKEN}`));
		expect(res.status).toBe(200);
		expect(res.headers.get("Cache-Control")).toContain("no-store");
		const text = await res.text();
		expect(text).not.toContain("712345678");
		expect(text).not.toContain("phone_number");
		expect(text).not.toContain("customer_phone");
		expect(text).not.toContain("payer_phone_number");
		expect(text).not.toContain('"payer"');

		expect(JSON.parse(text)).toEqual({
			object: "payment_link",
			invoice_number: "INV-000001",
			amount_due: 150_000,
			currency: "KES",
			status: "OPEN",
			merchant: { name: "Acme" },
			payments: [
				{
					text: "M-PESA SGH7X2K9QZ",
					amount: 50_000,
					currency: "KES",
					paid_at: null,
				},
			],
		});
	});

	test("POST /pay/:token answers unknown network and unknown stream as unavailable method (4xx, never 500)", async () => {
		const unknownMobileRes = await handler(
			new Request(`${BASE}/pay/${INVOICE_TOKEN}`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					payment_method: {
						type: "mobile_money",
						network: "unknown_net",
						phone: BUYER_PHONE,
					},
				}),
			}),
		);
		expect(unknownMobileRes.status).toBe(400);
		expect(unknownMobileRes.headers.get("Cache-Control")).toContain("no-store");
		// SAFETY: status 400 responses from the router follow the error envelope containing error.code.
		const unknownMobileJson =
			(await unknownMobileRes.json()) as ErrorCodeEnvelope;
		expect(unknownMobileJson.error.code).toBe("PAYMENT_METHOD_INACTIVE");

		const unknownStablecoinRes = await handler(
			new Request(`${BASE}/pay/${INVOICE_TOKEN}`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					payment_method: {
						type: "stablecoin",
						network: "unknown_chain",
						asset: "USDC",
					},
				}),
			}),
		);
		expect(unknownStablecoinRes.status).toBe(400);
		expect(unknownStablecoinRes.headers.get("Cache-Control")).toContain(
			"no-store",
		);
		// SAFETY: status 400 responses from the router follow the error envelope containing error.code.
		const unknownStablecoinJson =
			(await unknownStablecoinRes.json()) as ErrorCodeEnvelope;
		expect(unknownStablecoinJson.error.code).toBe("PAYMENT_METHOD_INACTIVE");

		const usdcAsset: ProviderAsset = {
			id: "usdc",
			symbol: "USDC",
			decimals: 6,
			unit: "USD",
			step: 1n,
			min: 1n,
			max: 1_000_000_000n,
		};
		const brokenStreamNetwork: ProviderNetwork = {
			id: "orphan_chain",
			slug: "orphan_chain",
			name: "Orphan Chain",
			family: "evm",
			methodType: "stablecoin",
			flow: "PAYER_TRANSFER",
			testnet: false,
			payer: { type: "address" },
			accounts: [],
			assets: [usdcAsset],
			acceptsUnsolicited: false,
			expectedWaitSeconds: { min: 10, max: 60 },
			explorerName: null,
			explorerTxTemplate: null,
			window: {
				expiresAfterMs: 900_000,
				minExpiresAfterMs: 60_000,
				watchGraceMs: 60_000,
				minWatchGraceMs: 10_000,
			},
		};
		const brokenStreamAdapter: PaymentProviderAdapter = {
			id: "ORPHAN_EVM",
			describe: () => ({
				networks: [brokenStreamNetwork],
				refunds: "none",
				partialRefunds: false,
				timing: {
					checksAfterMs: [],
					checkEveryMs: 10_000,
					hintChecksAfterMs: [],
					unknownOutcomeFailAfterMs: null,
					silentQueryAfterMs: null,
					promptExpiresAfterMs: null,
					promptWatchAfterMs: null,
					receiptChecksAfterMs: {},
				},
			}),
			collect: {
				normalizePayer: () => null,
				prepare: () => ({ type: "refused", code: "UNSUPPORTED" }),
				send: async () => ({ type: "started", providerReference: "x" }),
				query: async () => ({ status: "pending", raw: null }),
				lookup: async () => ({ status: "not_found" }),
			},
			inbound: { routes: {}, verify: async () => "trusted" },
			observe: {
				streams: () => [],
				head: async () => ({
					position: { order: 0n, token: "0" },
					headTime: new Date(),
					latestTime: null,
				}),
				scan: async () => ({
					facts: [],
					dropped: [],
					next: { order: 0n, token: "0" },
					nextTime: null,
				}),
			},
			errors: {
				codes: {
					collect: new Map(),
					refund: new Map(),
					payout: new Map(),
					balance: new Map(),
				},
				fallback: "provider_error",
			},
			check: async () => ({
				outcome: "passed",
				code: null,
				results: [],
				latestTime: null,
			}),
		};
		store.invoices.get(INVOICE_TOKEN)!.currency = Currency.USD;
		context.paymentRegistry = buyerRegistry().register(brokenStreamAdapter);
		handler = router(context, { routeServerOnly: "all" }).handler;

		const unknownStreamRes = await handler(
			new Request(`${BASE}/pay/${INVOICE_TOKEN}`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					payment_method: {
						type: "stablecoin",
						network: "orphan_chain",
						asset: "USDC",
					},
				}),
			}),
		);
		expect(unknownStreamRes.status).toBe(400);
		expect(unknownStreamRes.headers.get("Cache-Control")).toContain("no-store");
		// SAFETY: status 400 responses from the router follow the error envelope containing error.code.
		const unknownStreamJson =
			(await unknownStreamRes.json()) as ErrorCodeEnvelope;
		expect(unknownStreamJson.error.code).toBe("PAYMENT_NETWORK_UNAVAILABLE");
	});

	test("POST /pay/:token answers malformed selection payloads with 400 unavailable method, never 500", async () => {
		const malformedBodies = [
			{ selection: null },
			{ selection: "bad" },
			{ selection: { id: 123 } },
			{ selection: { type: "mobile_money", network: "mpesa" } },
		];
		for (const payload of malformedBodies) {
			const res = await handler(
				new Request(`${BASE}/pay/${INVOICE_TOKEN}`, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(payload),
				}),
			);
			expect(res.status).toBe(400);
			expect(res.headers.get("Cache-Control")).toContain("no-store");
			// SAFETY: status 400 responses from the router follow the error envelope containing error.code.
			const json = (await res.json()) as ErrorCodeEnvelope;
			expect(json.error.code).toBe("PAYMENT_METHOD_INACTIVE");
		}
	});

	test("POST /pay/:token refuses another customer's saved method and detached saved methods with a uniform buyer-safe 404 containing no customer id", async () => {
		store.paymentMethods.set("pm_other_customer", {
			id: "pm_other_customer",
			customer_id: "cus_someone_else",
			provider: "daraja",
			payer: { type: "phone", value: BUYER_PHONE, display: "07••••5678" },
			deleted_at: null,
		});
		store.paymentMethods.set("pm_detached", {
			id: "pm_detached",
			customer_id: null,
			provider: "daraja",
			payer: { type: "phone", value: BUYER_PHONE, display: "07••••5678" },
			deleted_at: null,
		});

		const results: Array<{ status: number; code: string; message: string }> =
			[];
		for (const id of ["pm_missing", "pm_other_customer", "pm_detached"]) {
			const res = await handler(
				new Request(`${BASE}/pay/${INVOICE_TOKEN}`, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ payment_method: { id } }),
				}),
			);
			expect(res.status).toBe(404);
			expect(res.headers.get("Cache-Control")).toContain("no-store");
			const text = await res.text();
			expect(text).not.toContain("cus_");
			expect(text).not.toContain(id);
			// SAFETY: status 404 responses from the router follow the error envelope containing error.code and error.message.
			const parsed = JSON.parse(text) as ErrorCodeEnvelope;
			results.push({
				status: res.status,
				code: parsed.error.code,
				message: parsed.error.message,
			});
		}

		expect(results[0]).toEqual(results[1]);
		expect(results[1]).toEqual(results[2]);
		expect(results[0]?.code).toBe("PAYMENT_METHOD_NOT_FOUND");
	});

	test("POST /pay/:token prepares once without queueing a phone prompt for PAYER_TRANSFER, refuses to cancel an in-flight prompt, and pays with saved method { id }", async () => {
		const usdcAsset: ProviderAsset = {
			id: "usdc",
			symbol: "USDC",
			decimals: 6,
			unit: "USD",
			step: 1n,
			min: 1n,
			max: 1_000_000_000n,
		};
		const baseNetwork: ProviderNetwork = {
			id: "base",
			slug: "base",
			name: "Base",
			family: "evm",
			methodType: "stablecoin",
			flow: "PAYER_TRANSFER",
			testnet: false,
			payer: { type: "address" },
			accounts: [],
			assets: [usdcAsset],
			acceptsUnsolicited: false,
			expectedWaitSeconds: { min: 10, max: 60 },
			explorerName: "Basescan",
			explorerTxTemplate: "https://basescan.org/tx/{tx}",
			window: {
				expiresAfterMs: 900_000,
				minExpiresAfterMs: 60_000,
				watchGraceMs: 60_000,
				minWatchGraceMs: 10_000,
			},
		};
		let prepareCalls = 0;
		const depositAddress = "0x8ba1f109551bD432803012645Ac136ddd64DBA72";
		const depositUri = `ethereum:${depositAddress}?value=25000000`;
		const evmAdapter: PaymentProviderAdapter = {
			id: "EVM",
			describe: () => ({
				networks: [baseNetwork],
				refunds: "none",
				partialRefunds: false,
				timing: {
					checksAfterMs: [],
					checkEveryMs: 10_000,
					hintChecksAfterMs: [],
					unknownOutcomeFailAfterMs: null,
					silentQueryAfterMs: null,
					promptExpiresAfterMs: null,
					promptWatchAfterMs: null,
					receiptChecksAfterMs: {},
				},
			}),
			collect: {
				normalizePayer: () => null,
				prepare: ({ expectedAmount }) => {
					prepareCalls += 1;
					return {
						type: "prepared",
						amount: expectedAmount,
						account: depositAddress,
						matchKeys: [],
						nextAction: {
							type: "send_transfer",
							network: "base",
							assetId: "usdc",
							recipient: depositAddress,
							amount: expectedAmount,
							paymentUri: depositUri,
							reference: null,
						},
					};
				},
				send: async () => ({ type: "started", providerReference: "x" }),
				query: async () => ({ status: "pending", raw: null }),
				lookup: async () => ({ status: "not_found" }),
			},
			inbound: { routes: {}, verify: async () => "trusted" },
			observe: {
				streams: () => [
					{
						id: "base-usdc",
						network: "base",
						activeEveryMs: 10_000,
						idleEveryMs: 60_000,
						historyMs: null,
					},
				],
				head: async () => ({
					position: { order: 0n, token: "0" },
					headTime: new Date(),
					latestTime: null,
				}),
				scan: async () => ({
					facts: [],
					dropped: [],
					next: { order: 0n, token: "0" },
					nextTime: null,
				}),
			},
			errors: {
				codes: {
					collect: new Map(),
					refund: new Map(),
					payout: new Map(),
					balance: new Map(),
				},
				fallback: "provider_error",
			},
			check: async () => ({
				outcome: "passed",
				code: null,
				results: [],
				latestTime: null,
			}),
		};

		const usdToken = "pay_usd_transfer_token";
		store.invoices.set(usdToken, {
			...store.invoices.get(INVOICE_TOKEN)!,
			id: "in_invoice_usd",
			number: "INV-000002",
			currency: Currency.USD,
			amount_due: 2_500,
			payment_token: usdToken,
		});
		const transferContext = {
			...context,
			internalQueues: undefined,
			internalAdapter: asInternalAdapter(
				Object.assign(claimStore, {
					findProviderNetworkHealth: async (
						provider: string,
						network: string,
					) => ({
						provider,
						network,
						status: "healthy" as const,
						code: null,
						checked_at: new Date(),
						healthy_since: new Date(),
						outage_started_at: null,
						updated_at: new Date(),
					}),
				}),
			),
			redis: {
				prefixKey: (key: string) => `senly:${key}`,
				get: async <T>() => {
					// SAFETY: heartbeat keys in this test store string worker ids.
					return "worker-1" as T;
				},
				set: async () => {},
				del: async () => {},
				consume: async () => ({
					admitted: true,
					count: 1,
					remaining: 99,
					reset: Date.now() + 60_000,
				}),
				consumeAll: async () => [],
				getRawClient: () => ({}),
			},
			paymentRegistry: buyerRegistry().register(evmAdapter),
		};
		const transferHandler = router(transferContext, {
			routeServerOnly: "all",
		}).handler;

		const transferRes = await transferHandler(
			new Request(`${BASE}/pay/${usdToken}`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					payment_method: {
						type: "stablecoin",
						network: "base",
						asset: "USDC",
					},
				}),
			}),
		);
		expect(transferRes.status).toBe(202);
		expect(transferRes.headers.get("Cache-Control")).toContain("no-store");
		expect(store.queuedJobs).toHaveLength(0);
		expect(prepareCalls).toBe(1);
		expect(await transferRes.json()).toMatchObject({
			object: "payment_attempt",
			status: "pending",
			payment_attempt: {
				type: "stablecoin",
				stage: "awaiting_transfer",
				network: "base",
				asset: "USDC",
				address: depositAddress,
				payment_uri: depositUri,
			},
		});

		const inFlightToken = "pay_inflight_conflict_token";
		const inFlightIntent = await store.createPaymentIntent({
			invoice_id: "in_inflight_1",
			status: PaymentIntentStatus.PROCESSING,
			amount: 2_500,
			currency: Currency.USD,
			phone_number: BUYER_PHONE,
		});
		// This pending prompt predates the current transfer-only USD registration.
		await claimStore.createPaymentAttempt({
			payment_intent_id: inFlightIntent.id,
			provider: "phonebank",
			network: "phone",
			flow: "PUSH_PROMPT",
			amount: 2500,
			currency: Currency.USD,
			asset_id: "USD",
			asset_symbol: "USD",
			asset_unit: "USD",
			asset_decimals: 2,
			asset_amount: 2500n,
			account: "existing",
		});
		await claimStore.updatePaymentAttemptStatusIfCurrent(
			claimStore.paymentAttempts.at(-1)!.id,
			["STARTED"],
			{ status: "PENDING", sent_at: new Date() },
		);
		store.invoices.set(inFlightToken, {
			...store.invoices.get(INVOICE_TOKEN)!,
			id: "in_inflight_1",
			number: "INV-000003",
			currency: Currency.USD,
			amount_due: 2_500,
			payment_intent_id: inFlightIntent.id,
			payment_token: inFlightToken,
		});
		const conflictRes = await transferHandler(
			new Request(`${BASE}/pay/${inFlightToken}`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					payment_method: {
						type: "stablecoin",
						network: "base",
						asset: "USDC",
					},
				}),
			}),
		);
		expect(conflictRes.status).toBe(409);
		// SAFETY: status 409 responses from the router follow the error envelope containing error.code.
		const conflictJson = (await conflictRes.json()) as ErrorCodeEnvelope;
		expect(conflictJson.error.code).toBe("PAYMENT_INTENT_ALREADY_PROCESSING");
		expect(store.paymentIntents.get(inFlightIntent.id)?.status).toBe(
			PaymentIntentStatus.PROCESSING,
		);

		store.paymentMethods.set("pm_saved_1", {
			id: "pm_saved_1",
			customer_id: "cus_secret_1",
			provider: "daraja",
			payer: { type: "phone", value: BUYER_PHONE, display: "07••••5678" },
			deleted_at: null,
		});
		const client = createCheckoutClient({
			apiURL: BASE,
			token: INVOICE_TOKEN,
			kind: "pay",
			fetch: (input, init) => handler(new Request(input, init)),
		});
		await new Promise((resolve) => setTimeout(resolve, 20));
		const savedPay = await client.transport.pay(
			{
				selection: { id: "pm_saved_1" },
				idempotencyKey: "idem_saved_pay_1",
			},
			new AbortController().signal,
		);
		expect(savedPay).toEqual({ nextAction: { type: "approve_on_phone" } });
		expect(store.queuedJobs.some((job) => job.type === "attempt_send")).toBe(
			true,
		);
		client.destroy();
	});

	test("payment_options exposes server fee_asset, chain_id, payment_uri_verified, explorer template, and joins wallet_connect_project_id onto catalogue browserTransports", async () => {
		const usdcAsset: ProviderAsset = {
			id: "eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
			symbol: "USDC",
			decimals: 6,
			unit: "USD",
			step: 10_000n,
			min: 1_000_000n,
			max: 10_000_000_000n,
		};
		const evmBaseNetwork: ProviderNetwork = {
			id: "base",
			slug: "base",
			name: "Base",
			family: "evm",
			methodType: "stablecoin",
			flow: "PAYER_TRANSFER",
			testnet: false,
			payer: { type: "address" },
			accounts: ["0x8ba1f109551bD432803012645Ac136ddd64DBA72"],
			assets: [usdcAsset],
			acceptsUnsolicited: true,
			expectedWaitSeconds: { min: 60, max: 960 },
			explorerName: "Basescan",
			explorerTxTemplate: "https://basescan.org/tx/{tx}",
			chainId: "8453",
			feeAsset: "ETH",
			browserTransports: ["walletconnect"],
			paymentUriVerified: false,
			window: {
				expiresAfterMs: 900_000,
				minExpiresAfterMs: 300_000,
				watchGraceMs: 2_700_000,
				minWatchGraceMs: 900_000,
			},
		};
		const customNetwork: ProviderNetwork = {
			...evmBaseNetwork,
			id: "custom_chain",
			slug: "custom_chain",
			name: "Custom Chain",
			family: "custom",
			chainId: "custom-1",
			feeAsset: "CUSTOM",
			browserTransports: [],
		};
		const makeStubAdapter = (
			id: string,
			network: ProviderNetwork,
		): PaymentProviderAdapter => ({
			id,
			describe: () => ({
				networks: [network],
				refunds: "none",
				partialRefunds: false,
				timing: {
					checksAfterMs: [],
					checkEveryMs: 10_000,
					hintChecksAfterMs: [],
					unknownOutcomeFailAfterMs: null,
					silentQueryAfterMs: null,
					promptExpiresAfterMs: null,
					promptWatchAfterMs: null,
					receiptChecksAfterMs: {},
				},
			}),
			collect: {
				normalizePayer: () => null,
				prepare: ({ expectedAmount }) => ({
					type: "prepared",
					amount: expectedAmount,
					account: network.accounts[0] ?? "",
					matchKeys: [],
					nextAction: {
						type: "send_transfer",
						network: network.id,
						assetId: usdcAsset.id,
						recipient: network.accounts[0] ?? "",
						amount: expectedAmount,
						paymentUri: null,
						reference: null,
					},
				}),
				lookup: async () => ({ status: "not_found" }),
			},
			observe: {
				streams: () => [
					{
						id: network.id,
						network: network.id,
						activeEveryMs: 10_000,
						idleEveryMs: 60_000,
						historyMs: null,
					},
				],
				head: async () => ({
					position: { order: 0n, token: "0" },
					headTime: new Date(),
					latestTime: null,
				}),
				scan: async () => ({
					facts: [],
					dropped: [],
					next: { order: 0n, token: "0" },
					nextTime: null,
				}),
			},
			errors: {
				codes: {
					collect: new Map(),
					refund: new Map(),
					payout: new Map(),
					balance: new Map(),
				},
				fallback: "provider_error",
			},
			check: async () => ({
				outcome: "passed",
				code: null,
				results: [],
				latestTime: null,
			}),
		});

		const session = store.sessions.get(SESSION_TOKEN)!;
		session.alternate_currencies = [Currency.USD];
		const optionsContext = {
			...context,
			internalAdapter: asInternalAdapter(
				Object.assign(claimStore, {
					findProviderNetworkHealth: async (
						provider: string,
						network: string,
					) => ({
						provider,
						network,
						status: "healthy" as const,
						code: null,
						checked_at: new Date(),
						healthy_since: new Date(),
						outage_started_at: null,
						updated_at: new Date(),
					}),
				}),
			),
			redis: {
				prefixKey: (key: string) => `senly:${key}`,
				get: async <T>() => {
					// SAFETY: heartbeat keys in this test store string worker ids.
					return "worker-1" as T;
				},
				set: async () => {},
				del: async () => {},
				consume: async () => ({
					admitted: true,
					count: 1,
					remaining: 99,
					reset: Date.now() + 60_000,
				}),
				consumeAll: async () => [],
				getRawClient: () => ({}),
			},
			paymentRegistry: buyerRegistry()
				.register(makeStubAdapter("EVM", evmBaseNetwork))
				.register(makeStubAdapter("CUSTOM_NO_WC", customNetwork)),
			options: {
				...context.options,
				walletConnectProjectId: "wc_proj_live_123",
			},
		};
		const optsHandler = router(optionsContext, {
			routeServerOnly: "all",
		}).handler;

		const res = await optsHandler(
			new Request(
				`${BASE}/checkout/sessions/public/${SESSION_TOKEN}/payment_options`,
			),
		);
		expect(res.status).toBe(200);
		expect(res.headers.get("Cache-Control")).toContain("no-store");
		// SAFETY: payment_options returns { options } matching the buyer payment options payload.
		const json = (await res.json()) as {
			options: Array<{
				type: string;
				networks: Array<{
					id: string;
					family?: string;
					chain_id?: string | null;
					name: string;
					fee_asset?: string;
					explorer_name?: string;
					explorer_tx_url?: string;
					expected_wait_seconds?: number;
					payment_uri_verified?: boolean;
					assets?: Array<{
						symbol: string;
						asset_id: string;
						decimals: number;
					}>;
					wallet_connect_project_id?: string | null;
				}>;
			}>;
		};
		const stablecoin = json.options.find((opt) => opt.type === "stablecoin");
		expect(stablecoin?.networks).toEqual([
			{
				id: "base",
				family: "evm",
				chain_id: "8453",
				name: "Base",
				fee_asset: "ETH",
				explorer_name: "Basescan",
				explorer_tx_url: "https://basescan.org/tx/{tx}",
				expected_wait_seconds: 960,
				payment_uri_verified: false,
				assets: [
					{
						symbol: "USDC",
						asset_id: usdcAsset.id,
						decimals: 6,
					},
				],
				wallet_connect_project_id: "wc_proj_live_123",
			},
			{
				id: "custom_chain",
				family: "custom",
				chain_id: "custom-1",
				name: "Custom Chain",
				fee_asset: "CUSTOM",
				explorer_name: "Basescan",
				explorer_tx_url: "https://basescan.org/tx/{tx}",
				expected_wait_seconds: 960,
				payment_uri_verified: false,
				assets: [
					{
						symbol: "USDC",
						asset_id: usdcAsset.id,
						decimals: 6,
					},
				],
				wallet_connect_project_id: null,
			},
		]);
	});

	test("POST /checkout/sessions/public/:token/pay reserves a stablecoin transfer without phone, replays Idempotency-Key without creating a second attempt, ignores fake report_transaction hints in attempt view, and flags network_delayed during outages", async () => {
		const usdcAsset: ProviderAsset = {
			id: "eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
			symbol: "USDC",
			decimals: 6,
			unit: "USD",
			step: 10_000n,
			min: 1_000_000n,
			max: 10_000_000_000n,
		};
		const depositAddress = "0x8ba1f109551bD432803012645Ac136ddd64DBA72";
		let prepareCalls = 0;
		const baseNetwork: ProviderNetwork = {
			id: "base",
			slug: "base",
			name: "Base",
			family: "evm",
			methodType: "stablecoin",
			flow: "PAYER_TRANSFER",
			testnet: false,
			payer: { type: "address" },
			accounts: [depositAddress],
			assets: [usdcAsset],
			acceptsUnsolicited: true,
			expectedWaitSeconds: { min: 60, max: 960 },
			explorerName: "Basescan",
			explorerTxTemplate: "https://basescan.org/tx/{tx}",
			chainId: "8453",
			feeAsset: "ETH",
			paymentUriVerified: false,
			window: {
				expiresAfterMs: 900_000,
				minExpiresAfterMs: 300_000,
				watchGraceMs: 2_700_000,
				minWatchGraceMs: 900_000,
			},
		};
		const evmAdapter: PaymentProviderAdapter = {
			id: "EVM",
			describe: () => ({
				networks: [baseNetwork],
				refunds: "none",
				partialRefunds: false,
				timing: {
					checksAfterMs: [],
					checkEveryMs: 10_000,
					hintChecksAfterMs: [],
					unknownOutcomeFailAfterMs: null,
					silentQueryAfterMs: null,
					promptExpiresAfterMs: null,
					promptWatchAfterMs: null,
					receiptChecksAfterMs: {},
				},
			}),
			collect: {
				normalizePayer: () => null,
				prepare: ({ expectedAmount }) => {
					prepareCalls += 1;
					const reserved = expectedAmount + 4_213n;
					return {
						type: "prepared",
						amount: reserved,
						account: depositAddress,
						matchKeys: [],
						nextAction: {
							type: "send_transfer",
							network: "base",
							assetId: usdcAsset.id,
							recipient: depositAddress,
							amount: reserved,
							paymentUri: null,
							reference: null,
						},
					};
				},
				lookup: async () => ({ status: "not_found" }),
			},
			observe: {
				streams: () => [
					{
						id: "base",
						network: "base",
						activeEveryMs: 10_000,
						idleEveryMs: 60_000,
						historyMs: null,
					},
				],
				head: async () => ({
					position: { order: 0n, token: "0" },
					headTime: new Date(),
					latestTime: null,
				}),
				scan: async () => ({
					facts: [],
					dropped: [],
					next: { order: 0n, token: "0" },
					nextTime: null,
				}),
			},
			errors: {
				codes: {
					collect: new Map(),
					refund: new Map(),
					payout: new Map(),
					balance: new Map(),
				},
				fallback: "provider_error",
			},
			check: async () => ({
				outcome: "passed",
				code: null,
				results: [],
				latestTime: null,
			}),
		};

		const session = store.sessions.get(SESSION_TOKEN)!;
		session.currency = Currency.USD;
		session.amount_subtotal = 775;
		session.amount_total = 775;
		store.sessionCurrencyOverride.set(SESSION_ID, Currency.USD);
		store.prices.set(PRICE_ID, {
			id: PRICE_ID,
			product_id: "prod_pro_1",
			currency: Currency.USD,
			unit_amount: 775,
			type: Price.ONE_TIME,
			active: true,
			deleted: false,
		});
		claimStore.priceCheckoutSessionLineItems = async () => [
			{
				price_id: PRICE_ID,
				product_id: "prod_pro_1",
				description: "Pro Plan",
				quantity: 1,
				unit_amount: 775,
				price_amount: 775,
				amount: 775,
				tax_amount: 0,
				tax_rate: 0,
				tax_behavior: "EXCLUSIVE",
				currency: Currency.USD,
				type: Price.ONE_TIME,
				trial_period_days: null,
			},
		];

		let networkOutage = false;
		const idempotencyMethods = createMemoryIdempotencyMethods();
		const scContext = {
			...context,
			internalQueues: undefined,
			internalAdapter: asInternalAdapter(
				Object.assign(claimStore, idempotencyMethods, {
					findProviderNetworkHealth: async (
						provider: string,
						network: string,
					) => ({
						provider,
						network,
						status: networkOutage
							? ("unhealthy" as const)
							: ("healthy" as const),
						code: networkOutage ? "RPC_STALLED" : null,
						checked_at: new Date(),
						healthy_since: networkOutage ? null : new Date(),
						outage_started_at: networkOutage
							? new Date(Date.now() - 60_000)
							: null,
						updated_at: new Date(),
					}),
				}),
			),
			redis: {
				prefixKey: (key: string) => `senly:${key}`,
				get: async <T>() => {
					// SAFETY: heartbeat keys in this test store string worker ids.
					return "worker-1" as T;
				},
				set: async () => {},
				del: async () => {},
				consume: async () => ({
					admitted: true,
					count: 1,
					remaining: 99,
					reset: Date.now() + 60_000,
				}),
				consumeAll: async () => [],
				getRawClient: () => ({}),
			},
			paymentRegistry: buyerRegistry().register(evmAdapter),
		};
		const scHandler = router(scContext, { routeServerOnly: "all" }).handler;

		const payBody = JSON.stringify({
			selection: {
				type: "stablecoin",
				network: "base",
				asset: "USDC",
				channel: "manual",
			},
		});
		const firstPay = await scHandler(
			new Request(`${BASE}/checkout/sessions/public/${SESSION_TOKEN}/pay`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Idempotency-Key": "idem_sc_checkout_1",
				},
				body: payBody,
			}),
		);
		expect(firstPay.status).toBe(202);
		expect(firstPay.headers.get("Cache-Control")).toContain("no-store");
		const firstText = await firstPay.text();
		expect(firstText).not.toContain('"payer"');
		// SAFETY: pay returns { payment_attempt } matching the buyer attempt response contract.
		const firstJson = JSON.parse(firstText) as {
			payment_attempt: {
				id: string;
				stage: string;
				amount: string;
				remaining: string;
				decimals: number;
				address: string;
				tx_id: string | null;
				network_delayed: boolean;
			};
		};
		expect(firstJson.payment_attempt).toMatchObject({
			type: "stablecoin",
			stage: "awaiting_transfer",
			network: "base",
			asset: "USDC",
			amount: "7754213",
			remaining: "7754213",
			decimals: 6,
			address: depositAddress,
			tx_id: null,
			network_delayed: false,
		});
		expect(prepareCalls).toBe(1);
		expect(claimStore.paymentAttempts).toHaveLength(1);

		const replayPay = await scHandler(
			new Request(`${BASE}/checkout/sessions/public/${SESSION_TOKEN}/pay`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Idempotency-Key": "idem_sc_checkout_1",
				},
				body: payBody,
			}),
		);
		expect(replayPay.status).toBe(202);
		expect(await replayPay.json()).toEqual(firstJson);
		expect(prepareCalls).toBe(1);
		expect(claimStore.paymentAttempts).toHaveLength(1);

		const reportRes = await scHandler(
			new Request(
				`${BASE}/checkout/sessions/public/${SESSION_TOKEN}/attempt/report_transaction`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						attempt_id: firstJson.payment_attempt.id,
						tx_id: "0xmade_up_fake_tx_id",
					}),
				},
			),
		);
		expect(reportRes.status).toBe(202);

		const attemptAfterFake = await scHandler(
			new Request(`${BASE}/checkout/sessions/public/${SESSION_TOKEN}/attempt`),
		);
		expect(attemptAfterFake.status).toBe(200);
		expect(attemptAfterFake.headers.get("Cache-Control")).toContain("no-store");
		expect(await attemptAfterFake.json()).toMatchObject({
			payment_attempt: {
				id: firstJson.payment_attempt.id,
				stage: "awaiting_transfer",
				tx_id: null,
				network_delayed: false,
			},
		});

		networkOutage = true;
		const delayedAttempt = await scHandler(
			new Request(`${BASE}/checkout/sessions/public/${SESSION_TOKEN}/attempt`),
		);
		expect(delayedAttempt.status).toBe(200);
		expect(await delayedAttempt.json()).toMatchObject({
			payment_attempt: {
				id: firstJson.payment_attempt.id,
				stage: "awaiting_transfer",
				network_delayed: true,
			},
		});
	});

	test("payment_options falls back to SENLY_WALLETCONNECT_PROJECT_ID when options.walletConnectProjectId is unset", async () => {
		const previous = process.env.SENLY_WALLETCONNECT_PROJECT_ID;
		process.env.SENLY_WALLETCONNECT_PROJECT_ID = "wc_env_fallback_456";
		try {
			const usdcAsset: ProviderAsset = {
				id: "eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
				symbol: "USDC",
				decimals: 6,
				unit: "USD",
				step: 10_000n,
				min: 1_000_000n,
				max: 10_000_000_000n,
			};
			const evmBaseNetwork: ProviderNetwork = {
				id: "base",
				slug: "base",
				name: "Base",
				family: "evm",
				methodType: "stablecoin",
				flow: "PAYER_TRANSFER",
				testnet: false,
				payer: { type: "address" },
				accounts: ["0x8ba1f109551bD432803012645Ac136ddd64DBA72"],
				assets: [usdcAsset],
				acceptsUnsolicited: true,
				expectedWaitSeconds: { min: 60, max: 960 },
				explorerName: "Basescan",
				explorerTxTemplate: "https://basescan.org/tx/{tx}",
				chainId: "8453",
				feeAsset: "ETH",
				browserTransports: ["walletconnect"],
				paymentUriVerified: false,
				window: {
					expiresAfterMs: 900_000,
					minExpiresAfterMs: 300_000,
					watchGraceMs: 2_700_000,
					minWatchGraceMs: 900_000,
				},
			};
			const stubAdapter: PaymentProviderAdapter = {
				id: "EVM",
				describe: () => ({
					networks: [evmBaseNetwork],
					refunds: "none",
					partialRefunds: false,
					timing: {
						checksAfterMs: [],
						checkEveryMs: 10_000,
						hintChecksAfterMs: [],
						unknownOutcomeFailAfterMs: null,
						silentQueryAfterMs: null,
						promptExpiresAfterMs: null,
						promptWatchAfterMs: null,
						receiptChecksAfterMs: {},
					},
				}),
				collect: {
					normalizePayer: () => null,
					prepare: ({ expectedAmount }) => ({
						type: "prepared",
						amount: expectedAmount,
						account: evmBaseNetwork.accounts[0] ?? "",
						matchKeys: [],
						nextAction: {
							type: "send_transfer",
							network: evmBaseNetwork.id,
							assetId: usdcAsset.id,
							recipient: evmBaseNetwork.accounts[0] ?? "",
							amount: expectedAmount,
							paymentUri: null,
							reference: null,
						},
					}),
					lookup: async () => ({ status: "not_found" }),
				},
				observe: {
					streams: () => [],
					head: async () => ({
						position: { order: 0n, token: "0" },
						headTime: new Date(),
						latestTime: null,
					}),
					scan: async () => ({
						facts: [],
						dropped: [],
						next: { order: 0n, token: "0" },
						nextTime: null,
					}),
				},
				errors: {
					codes: {
						collect: new Map(),
						refund: new Map(),
						payout: new Map(),
						balance: new Map(),
					},
					fallback: "provider_error",
				},
				check: async () => ({
					outcome: "passed",
					code: null,
					results: [],
					latestTime: null,
				}),
			};
			const session = store.sessions.get(SESSION_TOKEN)!;
			session.alternate_currencies = [Currency.USD];
			const envContext = {
				...context,
				internalAdapter: asInternalAdapter(
					Object.assign(claimStore, {
						findProviderNetworkHealth: async (
							provider: string,
							network: string,
						) => ({
							provider,
							network,
							status: "healthy" as const,
							code: null,
							checked_at: new Date(),
							healthy_since: new Date(),
							outage_started_at: null,
							updated_at: new Date(),
						}),
					}),
				),
				redis: {
					prefixKey: (key: string) => `senly:${key}`,
					get: async <T>() => {
						// SAFETY: heartbeat keys in this test store string worker ids.
						return "worker-1" as T;
					},
					set: async () => {},
					del: async () => {},
					consume: async () => ({
						admitted: true,
						count: 1,
						remaining: 99,
						reset: Date.now() + 60_000,
					}),
					consumeAll: async () => [],
					getRawClient: () => ({}),
				},
				paymentRegistry: buyerRegistry().register(stubAdapter),
			};
			const envHandler = router(envContext, { routeServerOnly: "all" }).handler;

			const res = await envHandler(
				new Request(
					`${BASE}/checkout/sessions/public/${SESSION_TOKEN}/payment_options`,
				),
			);
			expect(res.status).toBe(200);
			// SAFETY: payment_options returns { options } matching the buyer payment options payload.
			const json = (await res.json()) as {
				options: Array<{
					type: string;
					networks: Array<{
						id: string;
						wallet_connect_project_id?: string | null;
					}>;
				}>;
			};
			const stablecoin = json.options.find((opt) => opt.type === "stablecoin");
			expect(stablecoin?.networks[0]?.wallet_connect_project_id).toBe(
				"wc_env_fallback_456",
			);
		} finally {
			if (previous === undefined) {
				delete process.env.SENLY_WALLETCONNECT_PROJECT_ID;
			} else {
				process.env.SENLY_WALLETCONNECT_PROJECT_ID = previous;
			}
		}
	});

	test("POST /checkout/sessions/public/:token/pay accepts payment_method mobile_money, resolves saved method phone on one-time sessions, and refuses bypassing unpaid KES subscriptions", async () => {
		const mmRes = await handler(
			new Request(`${BASE}/checkout/sessions/public/${SESSION_TOKEN}/pay`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					payment_method: {
						type: "mobile_money",
						network: "mpesa",
						phone: "0712345678",
					},
				}),
			}),
		);
		expect(mmRes.status).toBe(202);
		const createdMmIntent = [...store.paymentIntents.values()].at(-1);
		expect(createdMmIntent?.phone_number).toBe(BUYER_PHONE);

		const savedToken = "cs_pub_saved_onetime_token_01";
		const savedSessionId = "cs_01923f3a-7c2e-7000-8000-000000000011";
		store.sessions.set(savedToken, {
			...store.sessions.get(SESSION_TOKEN)!,
			id: savedSessionId,
			payment_intent_id: null,
			subscription_id: null,
		});
		store.paymentMethods.set("pm_saved_onetime", {
			id: "pm_saved_onetime",
			customer_id: "cus_secret_1",
			provider: "daraja",
			payer: { type: "phone", value: "0712345678", display: "07••••5678" },
			deleted_at: null,
		});
		const savedRes = await handler(
			new Request(`${BASE}/checkout/sessions/public/${savedToken}/pay`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					payment_method: { id: "pm_saved_onetime" },
				}),
			}),
		);
		expect(savedRes.status).toBe(202);
		const savedIntent = [...store.paymentIntents.values()].at(-1);
		expect(savedIntent?.phone_number).toBe(BUYER_PHONE);
		const phoneLimitKeys = memoryRedis
			.keys()
			.filter((key) => key.startsWith("stk_prompts:phone:"));
		expect(phoneLimitKeys).toHaveLength(1);
		expect(store.queuedJobs.some((job) => job.type === "attempt_send")).toBe(
			true,
		);

		const subToken = "cs_pub_kes_sub_bypass_token_01";
		const subSessionId = "cs_01923f3a-7c2e-7000-8000-000000000022";
		const subPriceId = "price_sub_recurring_1";
		const subId = "sub_existing_unpaid_1";
		const subInvoiceId = "in_sub_unpaid_1";
		store.prices.set(subPriceId, {
			id: subPriceId,
			product_id: "prod_sub_1",
			currency: Currency.KES,
			unit_amount: 150_000,
			type: Price.RECURRING,
			active: true,
			deleted: false,
		});
		store.sessions.set(subToken, {
			...store.sessions.get(SESSION_TOKEN)!,
			id: subSessionId,
			mode: CheckoutSessionMode.SUBSCRIPTION,
			currency: Currency.KES,
			payment_intent_id: null,
			subscription_id: subId,
			line_items: [
				{
					id: 2,
					object: "checkout_session_line_item",
					session_id: subSessionId,
					price_id: subPriceId,
					quantity: 1,
					created_at: Math.floor(Date.now() / 1000),
				},
			],
		});
		let completedOpenCalls = 0;
		const subInvoice: FakeInvoiceRow = {
			...store.invoices.get(INVOICE_TOKEN)!,
			id: subInvoiceId,
			subscription_id: subId,
			status: InvoiceStatus.OPEN,
			currency: Currency.KES,
			amount_due: 150_000,
			tax: 0,
			discount: 0,
			payment_intent_id: null,
		};
		store.invoices.set("inv_sub_token", subInvoice);
		const subAdapter = partialFake<PaymentContext["adapter"]>({
			...context.adapter,
			update: async () => ({}),
		});
		subAdapter.transaction = async (callback) => callback(subAdapter);
		const subHandler = router(
			{
				...context,
				adapter: subAdapter,
				internalAdapter: asInternalAdapter(
					Object.assign(claimStore, {
						priceCheckoutSessionLineItems: async (id: string) =>
							id === subSessionId
								? [
										{
											price_id: subPriceId,
											product_id: "prod_sub_1",
											description: "Monthly Plan",
											quantity: 1,
											unit_amount: 150_000,
											price_amount: 150_000,
											amount: 150_000,
											tax_amount: 0,
											tax_rate: 0,
											tax_behavior: "EXCLUSIVE",
											currency: Currency.KES,
											type: Price.RECURRING,
											trial_period_days: null,
										},
									]
								: store.priceCheckoutSessionLineItems(),
						findSubscriptionById: async (id: string) =>
							id === subId ? { id, payment_method_id: "pm_saved_sub" } : null,
						findPendingSubscriptionInvoices: async (id: string) =>
							id === subId || id === subId.replace(/^sub_/, "")
								? [subInvoice]
								: [],
						findInvoiceById: async (id: string) =>
							id === subInvoiceId ? subInvoice : null,
						lockInvoiceWithOwners: async () => {},
						completeOpenCheckoutSession: async () => {
							completedOpenCalls += 1;
							return null;
						},
					}),
				),
			},
			{ routeServerOnly: "all" },
		).handler;

		const stablecoinBypassRes = await subHandler(
			new Request(`${BASE}/checkout/sessions/public/${subToken}/pay`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					payment_method: {
						type: "stablecoin",
						network: "base",
						asset: "USDC",
					},
				}),
			}),
		);
		expect(stablecoinBypassRes.status).toBe(400);
		expect(completedOpenCalls).toBe(0);
		expect(store.sessions.get(subToken)?.status).toBe(
			CheckoutSessionStatus.OPEN,
		);

		const unknownSavedRes = await subHandler(
			new Request(`${BASE}/checkout/sessions/public/${subToken}/pay`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					payment_method: { id: "pm_does_not_exist" },
				}),
			}),
		);
		expect(unknownSavedRes.status).toBe(404);
		expect(completedOpenCalls).toBe(0);
		expect(store.sessions.get(subToken)?.status).toBe(
			CheckoutSessionStatus.OPEN,
		);

		store.paymentMethods.set("pm_saved_sub", {
			id: "pm_saved_sub",
			customer_id: "cus_secret_1",
			provider: "daraja",
			payer: { type: "phone", value: "0722112233", display: "07••••2233" },
			deleted_at: null,
		});
		const validSavedSubRes = await subHandler(
			new Request(`${BASE}/checkout/sessions/public/${subToken}/pay`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					payment_method: { id: "pm_saved_sub" },
				}),
			}),
		);
		expect(validSavedSubRes.status).toBe(202);
		expect(completedOpenCalls).toBe(0);
		const subIntent = [...store.paymentIntents.values()].at(-1);
		expect(subIntent?.phone_number).toBe("+254722112233");
	});

	test("POST /checkout/sessions/public/:token/pay schedules attempt_expire for stablecoin, refuses mobile-money against open PAYER_TRANSFER, and returns 409 on stablecoin race", async () => {
		const usdcAsset: ProviderAsset = {
			id: "eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
			symbol: "USDC",
			decimals: 6,
			unit: "USD",
			step: 10_000n,
			min: 1_000_000n,
			max: 10_000_000_000n,
		};
		const depositAddress = "0x8ba1f109551bD432803012645Ac136ddd64DBA72";
		const baseNetwork: ProviderNetwork = {
			id: "base",
			slug: "base",
			name: "Base",
			family: "evm",
			methodType: "stablecoin",
			flow: "PAYER_TRANSFER",
			testnet: false,
			payer: { type: "address" },
			accounts: [depositAddress],
			assets: [usdcAsset],
			acceptsUnsolicited: true,
			expectedWaitSeconds: { min: 60, max: 960 },
			explorerName: "Basescan",
			explorerTxTemplate: "https://basescan.org/tx/{tx}",
			chainId: "8453",
			feeAsset: "ETH",
			paymentUriVerified: false,
			window: {
				expiresAfterMs: 900_000,
				minExpiresAfterMs: 300_000,
				watchGraceMs: 2_700_000,
				minWatchGraceMs: 900_000,
			},
		};
		const evmAdapter: PaymentProviderAdapter = {
			id: "EVM",
			describe: () => ({
				networks: [baseNetwork],
				refunds: "none",
				partialRefunds: false,
				timing: {
					checksAfterMs: [],
					checkEveryMs: 10_000,
					hintChecksAfterMs: [],
					unknownOutcomeFailAfterMs: null,
					silentQueryAfterMs: null,
					promptExpiresAfterMs: null,
					promptWatchAfterMs: null,
					receiptChecksAfterMs: {},
				},
			}),
			collect: {
				normalizePayer: () => null,
				prepare: ({ expectedAmount }) => ({
					type: "prepared",
					amount: expectedAmount + 4213n,
					expectedAmount,
					offset: 4213n,
					account: depositAddress,
					matchKeys: [],
					nextAction: {
						type: "send_transfer",
						network: "base",
						assetId: usdcAsset.id,
						recipient: depositAddress,
						amount: expectedAmount + 4213n,
						paymentUri: null,
						reference: null,
					},
				}),
				lookup: async () => ({ status: "not_found" }),
			},
			observe: {
				streams: () => [
					{
						id: "base",
						network: "base",
						activeEveryMs: 10_000,
						idleEveryMs: 60_000,
						historyMs: null,
					},
				],
				head: async () => ({
					position: { order: 0n, token: "0" },
					headTime: new Date(),
					latestTime: null,
				}),
				scan: async () => ({
					facts: [],
					dropped: [],
					next: { order: 0n, token: "0" },
					nextTime: null,
				}),
			},
			errors: {
				codes: {
					collect: new Map(),
					refund: new Map(),
					payout: new Map(),
					balance: new Map(),
				},
				fallback: "provider_error",
			},
			check: async () => ({
				outcome: "passed",
				code: null,
				results: [],
				latestTime: null,
			}),
		};

		const session = store.sessions.get(SESSION_TOKEN)!;
		session.currency = Currency.USD;
		session.amount_subtotal = 775;
		session.amount_total = 775;
		store.sessionCurrencyOverride.set(SESSION_ID, Currency.USD);
		store.prices.set(PRICE_ID, {
			id: PRICE_ID,
			product_id: "prod_pro_1",
			currency: Currency.USD,
			unit_amount: 775,
			type: Price.ONE_TIME,
			active: true,
			deleted: false,
		});
		claimStore.priceCheckoutSessionLineItems = async () => [
			{
				price_id: PRICE_ID,
				product_id: "prod_pro_1",
				description: "Pro Plan",
				quantity: 1,
				unit_amount: 775,
				price_amount: 775,
				amount: 775,
				tax_amount: 0,
				tax_rate: 0,
				tax_behavior: "EXCLUSIVE",
				currency: Currency.USD,
				type: Price.ONE_TIME,
				trial_period_days: null,
			},
		];

		const scheduledJobs: Array<{
			name: string;
			data: { type?: string; data?: { attempt_id?: string; network?: string } };
			opts?: { delay?: number };
		}> = [];
		let failLinkOnce = false;
		const originalLink =
			claimStore.linkCheckoutSessionPaymentIntent.bind(claimStore);
		const raceContext = {
			...context,
			internalAdapter: asInternalAdapter(
				Object.assign(claimStore, {
					findPaymentAttempt: async (id: string) =>
						claimStore.paymentAttempts.find((attempt) => attempt.id === id) ??
						null,
					findProviderNetworkHealth: async (
						provider: string,
						network: string,
					) => ({
						provider,
						network,
						status: "healthy" as const,
						code: null,
						checked_at: new Date(),
						healthy_since: new Date(),
						outage_started_at: null,
						updated_at: new Date(),
					}),
					linkCheckoutSessionPaymentIntent: async (
						...args: Parameters<
							typeof claimStore.linkCheckoutSessionPaymentIntent
						>
					) => {
						if (failLinkOnce) {
							failLinkOnce = false;
							return null;
						}
						return originalLink(...args);
					},
				}),
			),
			internalQueues: partialFake<PaymentContext["internalQueues"]>({
				payment: {
					async getJob() {
						return undefined;
					},
					async add(
						name: string,
						data: {
							type?: string;
							data?: { attempt_id?: string; network?: string };
						},
						opts?: { delay?: number },
					) {
						scheduledJobs.push({ name, data, opts });
						return {};
					},
				},
			}),
			redis: {
				prefixKey: (key: string) => `senly:${key}`,
				get: async <T>() => {
					// SAFETY: heartbeat keys in this test store string worker ids.
					return "worker-1" as T;
				},
				set: async () => {},
				del: async () => {},
				consume: async () => ({
					admitted: true,
					count: 1,
					remaining: 99,
					reset: Date.now() + 60_000,
				}),
				consumeAll: async () => [],
				getRawClient: () => ({}),
			},
			paymentRegistry: buyerRegistry().register(evmAdapter),
		};
		const raceHandler = router(raceContext, { routeServerOnly: "all" }).handler;

		const scPay = await raceHandler(
			new Request(`${BASE}/checkout/sessions/public/${SESSION_TOKEN}/pay`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					selection: {
						type: "stablecoin",
						network: "base",
						asset: "USDC",
						channel: "manual",
					},
				}),
			}),
		);
		expect(scPay.status).toBe(202);
		expect(
			scheduledJobs.some(
				(job) =>
					job.data.type === "attempt_expire" &&
					job.data.data?.network === "base" &&
					(job.opts?.delay ?? 0) > 0,
			),
		).toBe(true);

		const mmConflictRes = await raceHandler(
			new Request(`${BASE}/checkout/sessions/public/${SESSION_TOKEN}/pay`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ phone_number: "0712345678" }),
			}),
		);
		expect(mmConflictRes.status).toBe(409);
		// SAFETY: status 409 responses from the router follow the error envelope containing error.code.
		const mmConflictJson = (await mmConflictRes.json()) as ErrorCodeEnvelope;
		expect(mmConflictJson.error.code).toBe("PAYMENT_INTENT_ALREADY_PROCESSING");

		const raceToken = "cs_pub_sc_race_token_01";
		const raceSessionId = "cs_01923f3a-7c2e-7000-8000-000000000033";
		store.sessions.set(raceToken, {
			...session,
			id: raceSessionId,
			payment_intent_id: null,
		});
		store.sessionCurrencyOverride.set(raceSessionId, Currency.USD);
		failLinkOnce = true;
		const raceRes = await raceHandler(
			new Request(`${BASE}/checkout/sessions/public/${raceToken}/pay`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					selection: {
						type: "stablecoin",
						network: "base",
						asset: "USDC",
						channel: "manual",
					},
				}),
			}),
		);
		expect(raceRes.status).toBe(409);
		// SAFETY: status 409 responses from the router follow the error envelope containing error.code.
		const raceJson = (await raceRes.json()) as ErrorCodeEnvelope;
		expect(raceJson.error.code).toBe("PAYMENT_INTENT_ALREADY_PROCESSING");
	});

	test("public buyer pay idempotency enforces key reuse, isolates scopes across tokens, reports in-progress 409, releases transient 409s, skips writes on unknown tokens, and replays POST /pay/:token", async () => {
		const idempotencyMethods = createMemoryIdempotencyMethods();
		const idemHandler = router(
			{
				...context,
				internalAdapter: asInternalAdapter(
					Object.assign(claimStore, idempotencyMethods),
				),
			},
			{ routeServerOnly: "all" },
		).handler;

		const unknownRes = await idemHandler(
			new Request(`${BASE}/checkout/sessions/public/cs_pub_missing_999/pay`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Idempotency-Key": "idem_unknown_tok",
				},
				body: JSON.stringify({ phone_number: "0712345678" }),
			}),
		);
		expect(unknownRes.status).toBe(404);
		expect(idempotencyMethods.records.size).toBe(0);

		const unknownPayRes = await idemHandler(
			new Request(`${BASE}/pay/pay_missing_999`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Idempotency-Key": "idem_unknown_pay_tok",
				},
				body: JSON.stringify({ phone_number: "0712345678" }),
			}),
		);
		expect(unknownPayRes.status).toBe(404);
		expect(idempotencyMethods.records.size).toBe(0);

		const firstRes = await idemHandler(
			new Request(`${BASE}/checkout/sessions/public/${SESSION_TOKEN}/pay`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Idempotency-Key": "idem_reuse_key",
				},
				body: JSON.stringify({ phone_number: "0712345678" }),
			}),
		);
		expect(firstRes.status).toBe(202);

		const reuseRes = await idemHandler(
			new Request(`${BASE}/checkout/sessions/public/${SESSION_TOKEN}/pay`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Idempotency-Key": "idem_reuse_key",
				},
				body: JSON.stringify({ phone_number: "0799999999" }),
			}),
		);
		expect(reuseRes.status).toBe(422);
		// SAFETY: status 422 responses from the router follow the error envelope containing error.code.
		const reuseJson = (await reuseRes.json()) as ErrorCodeEnvelope;
		expect(reuseJson.error.code).toBe("IDEMPOTENCY_KEY_REUSE");

		const secondToken = "cs_pub_second_scope_token_02";
		const secondSessionId = "cs_01923f3a-7c2e-7000-8000-000000000044";
		store.sessions.set(secondToken, {
			...store.sessions.get(SESSION_TOKEN)!,
			id: secondSessionId,
			payment_intent_id: null,
		});
		const otherScopeRes = await idemHandler(
			new Request(`${BASE}/checkout/sessions/public/${secondToken}/pay`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Idempotency-Key": "idem_reuse_key",
				},
				body: JSON.stringify({ phone_number: "0799999999" }),
			}),
		);
		expect(otherScopeRes.status).toBe(202);

		const thirdToken = "cs_pub_inflight_idem_token_03";
		const thirdSessionId = "cs_01923f3a-7c2e-7000-8000-000000000055";
		store.sessions.set(thirdToken, {
			...store.sessions.get(SESSION_TOKEN)!,
			id: thirdSessionId,
			payment_intent_id: null,
		});
		let releaseInFlight: () => void = () => {};
		const inFlightGate = new Promise<void>((resolve) => {
			releaseInFlight = resolve;
		});
		let enteredInFlight = false;
		const inFlightHandler = router(
			{
				...context,
				internalAdapter: asInternalAdapter(
					Object.assign(claimStore, idempotencyMethods, {
						findAgentOrderByCheckoutSessionId: async (id: string) => {
							if (id === thirdSessionId && !enteredInFlight) {
								enteredInFlight = true;
								await inFlightGate;
							}
							return null;
						},
					}),
				),
			},
			{ routeServerOnly: "all" },
		).handler;
		const firstInFlightPromise = inFlightHandler(
			new Request(`${BASE}/checkout/sessions/public/${thirdToken}/pay`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Idempotency-Key": "idem_in_flight_key",
				},
				body: JSON.stringify({ phone_number: "0712345678" }),
			}),
		);
		await new Promise((resolve) => setTimeout(resolve, 15));
		const inProgressRes = await inFlightHandler(
			new Request(`${BASE}/checkout/sessions/public/${thirdToken}/pay`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Idempotency-Key": "idem_in_flight_key",
				},
				body: JSON.stringify({ phone_number: "0712345678" }),
			}),
		);
		expect(inProgressRes.status).toBe(409);
		// SAFETY: status 409 responses from the router follow the error envelope containing error.code.
		const inProgressJson = (await inProgressRes.json()) as ErrorCodeEnvelope;
		expect(inProgressJson.error.code).toBe("IDEMPOTENCY_IN_PROGRESS");
		releaseInFlight();
		const firstInFlightRes = await firstInFlightPromise;
		expect(firstInFlightRes.status).toBe(202);

		const transientToken = "cs_pub_transient_409_token_04";
		const transientSessionId = "cs_01923f3a-7c2e-7000-8000-000000000066";
		store.sessions.set(transientToken, {
			...store.sessions.get(SESSION_TOKEN)!,
			id: transientSessionId,
			payment_intent_id: null,
		});
		let blockAsAgentOrder = true;
		const transientHandler = router(
			{
				...context,
				internalAdapter: asInternalAdapter(
					Object.assign(claimStore, idempotencyMethods, {
						findAgentOrderByCheckoutSessionId: async (id: string) =>
							id === transientSessionId && blockAsAgentOrder
								? { id: "ao_1" }
								: null,
					}),
				),
			},
			{ routeServerOnly: "all" },
		).handler;
		const transientFail = await transientHandler(
			new Request(`${BASE}/checkout/sessions/public/${transientToken}/pay`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Idempotency-Key": "idem_transient_retry",
				},
				body: JSON.stringify({ phone_number: "0712345678" }),
			}),
		);
		expect(transientFail.status).toBe(409);
		blockAsAgentOrder = false;
		const transientRetry = await transientHandler(
			new Request(`${BASE}/checkout/sessions/public/${transientToken}/pay`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Idempotency-Key": "idem_transient_retry",
				},
				body: JSON.stringify({ phone_number: "0712345678" }),
			}),
		);
		expect(transientRetry.status).toBe(202);

		const payFirst = await idemHandler(
			new Request(`${BASE}/pay/${INVOICE_TOKEN}`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Idempotency-Key": "idem_pay_token_replay",
				},
				body: JSON.stringify({ phone_number: "0722334455" }),
			}),
		);
		expect(payFirst.status).toBe(202);
		const payFirstBody = await payFirst.json();
		const intentsAfterFirst = store.paymentIntents.size;

		const payReplay = await idemHandler(
			new Request(`${BASE}/pay/${INVOICE_TOKEN}`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Idempotency-Key": "idem_pay_token_replay",
				},
				body: JSON.stringify({ phone_number: "0722334455" }),
			}),
		);
		expect(payReplay.status).toBe(202);
		expect(await payReplay.json()).toEqual(payFirstBody);
		expect(store.paymentIntents.size).toBe(intentsAfterFirst);

		const closedToken = "cs_closed_no_idem_claim_token";
		store.sessions.set(closedToken, {
			...store.sessions.get(SESSION_TOKEN)!,
			id: "cs_closed_no_idem_claim",
			status: CheckoutSessionStatus.COMPLETE,
		});
		const recordsBeforeClosed = idempotencyMethods.records.size;
		const closedRes = await idemHandler(
			new Request(`${BASE}/checkout/sessions/public/${closedToken}/pay`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Idempotency-Key": "idem_closed_session_no_write",
				},
				body: JSON.stringify({ phone_number: "0712345678" }),
			}),
		);
		expect(closedRes.status).toBe(410);
		expect(idempotencyMethods.records.size).toBe(recordsBeforeClosed);
	});
});
