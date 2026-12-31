import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CHECKOUT_DEFAULTS } from "../src/checkout";
import type {
	CheckoutPayInput,
	CheckoutPayResult,
} from "../src/checkout-client";
import {
	type CheckoutPaymentOption,
	type CheckoutSessionTotals,
	type CheckoutTransport,
	isAbortError,
	type StablecoinAttemptView,
} from "../src/checkout-client";
import {
	CHECKOUT_POLL_FAST_MS,
	CHECKOUT_POLL_SLOW_MS,
	createCheckoutClient,
} from "../src/checkout-client-store";
import { createCheckoutSubmission } from "../src/checkout-submission";

const OPTIONS: readonly CheckoutPaymentOption[] = [
	{
		type: "mobile_money",
		currency: "KES",
		networks: [{ id: "mpesa", name: "M-Pesa" }],
	},
	{ type: "stablecoin", currency: "USD", networks: [] },
];

const ATTEMPT: StablecoinAttemptView = {
	type: "stablecoin",
	id: "att_1",
	stage: "awaiting_transfer",
	network: "base",
	asset: "USDC",
	amount: "7754213",
	remaining: "7754213",
	decimals: 6,
	address: "0x8ba1f109551bD432803012645Ac136ddd64DBA72",
	paymentUri: null,
	expiresAt: "2026-11-18T12:15:00.000Z",
	serverTime: "2026-11-18T12:00:00.000Z",
	txId: null,
	networkDelayed: false,
};

function abortable(signal: AbortSignal): Promise<never> {
	const { promise, reject } = Promise.withResolvers<never>();
	signal.addEventListener("abort", () => reject(signal.reason));
	return promise;
}

function transport(overrides: Partial<CheckoutTransport> = {}) {
	return {
		paymentOptions: vi.fn(async () => ({ currency: "KES", options: OPTIONS })),
		switchCurrency: vi.fn(async () => {}),
		pay: vi.fn(async () => ({
			nextAction: { type: "approve_on_phone" as const },
		})),
		attempt: vi.fn(async (): Promise<StablecoinAttemptView | null> => ATTEMPT),
		reportTransaction: vi.fn(async () => {}),
		...overrides,
	};
}

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("createCheckoutClient options", () => {
	it("loads the payment options and takes the session currency", async () => {
		const fake = transport();
		const client = createCheckoutClient({ transport: fake });
		expect(client.getSnapshot()).toEqual({
			options: { status: "loading", value: [] },
			currency: null,
			totals: null,
			attempt: null,
		});
		await vi.advanceTimersByTimeAsync(0);
		expect(client.getSnapshot().options).toEqual({
			status: "ready",
			value: OPTIONS,
		});
		expect(client.getSnapshot().currency).toBe("KES");
	});

	it("reports an options failure", async () => {
		const client = createCheckoutClient({
			transport: transport({
				paymentOptions: vi.fn(async () => {
					throw new Error("offline");
				}),
			}),
		});
		await vi.advanceTimersByTimeAsync(0);
		expect(client.getSnapshot().options).toEqual({
			status: "error",
			value: [],
		});
	});

	it("recognizes only the server's specific checkout completion response", async () => {
		const complete = {
			code: "CHECKOUT_SESSION_NOT_PAYABLE",
			context: { reason: "complete" },
		};
		for (const [status, error, expected] of [
			[410, complete, "complete"],
			[410, { ...complete, context: { reason: "expired" } }, undefined],
			[410, { ...complete, code: "INVOICE_NOT_PAYABLE" }, undefined],
			[410, { message: "Checkout complete" }, undefined],
			[410, null, undefined],
			[403, complete, undefined],
			[500, complete, undefined],
		] as const) {
			const client = createCheckoutClient({
				apiURL: "https://shop.test/api/billing",
				token: "cs_pub_trial",
				fetch: async () => Response.json({ error }, { status }),
			});
			await vi.advanceTimersByTimeAsync(0);
			const snapshot = client.getSnapshot();
			expect(snapshot.options.status).toBe("error");
			expect(snapshot.options.reason).toBe(expected);
			expect(snapshot.attempt).toBeNull();
			expect(snapshot.totals).toBeNull();
			client.destroy();
		}
	});

	it("keeps an empty option list ready", async () => {
		const client = createCheckoutClient({
			transport: transport({
				paymentOptions: vi.fn(async () => ({ currency: "USD", options: [] })),
			}),
		});
		await vi.advanceTimersByTimeAsync(0);
		expect(client.getSnapshot()).toMatchObject({
			options: { status: "ready", value: [] },
			currency: "USD",
		});
	});

	it("starts ready with options the server already returned and never fetches them", async () => {
		const fake = transport();
		const client = createCheckoutClient({
			transport: fake,
			initialPaymentOptions: { currency: "KES", options: OPTIONS },
		});
		expect(client.getSnapshot()).toEqual({
			options: { status: "ready", value: OPTIONS },
			currency: "KES",
			totals: null,
			attempt: null,
		});
		await vi.advanceTimersByTimeAsync(0);
		expect(fake.paymentOptions).not.toHaveBeenCalled();
	});

	it("stops polling through the function pollAttempt returns", async () => {
		const attempt = vi.fn(
			async (): Promise<StablecoinAttemptView | null> => ATTEMPT,
		);
		const fake = transport({ attempt });
		const client = createCheckoutClient({ transport: fake });
		const stop = client.pollAttempt();
		await vi.advanceTimersByTimeAsync(0);
		const calls = attempt.mock.calls.length;
		stop();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(attempt.mock.calls.length).toBe(calls);
	});
});

describe("createCheckoutClient switchCurrency", () => {
	it("switches the currency and drops the attempt view", async () => {
		const fake = transport();
		const client = createCheckoutClient({ transport: fake });
		await vi.advanceTimersByTimeAsync(0);
		client.pollAttempt();
		await vi.advanceTimersByTimeAsync(0);
		expect(client.getSnapshot().attempt).toEqual(ATTEMPT);

		await client.switchCurrency("USD");
		expect(fake.switchCurrency).toHaveBeenCalledWith(
			"USD",
			expect.any(AbortSignal),
		);
		expect(client.getSnapshot()).toMatchObject({
			currency: "USD",
			attempt: null,
		});
		client.destroy();
	});

	it("does not call the transport for the current currency", async () => {
		const fake = transport();
		const client = createCheckoutClient({ transport: fake });
		await vi.advanceTimersByTimeAsync(0);
		await client.switchCurrency("KES");
		expect(fake.switchCurrency).not.toHaveBeenCalled();
	});

	it("rejects and changes nothing when the switch fails", async () => {
		const client = createCheckoutClient({
			transport: transport({
				switchCurrency: vi.fn(async () => {
					throw new Error("transaction_in_progress");
				}),
			}),
		});
		await vi.advanceTimersByTimeAsync(0);
		const before = client.getSnapshot();
		await expect(client.switchCurrency("USD")).rejects.toThrow(
			"transaction_in_progress",
		);
		expect(client.getSnapshot()).toBe(before);
	});

	it("ignores an older switchCurrency response that resolves after a newer switch", async () => {
		const usd = Promise.withResolvers<CheckoutSessionTotals>();
		const eur = Promise.withResolvers<CheckoutSessionTotals>();
		const client = createCheckoutClient({
			transport: transport({
				switchCurrency: vi.fn((currency: string) =>
					currency === "USD" ? usd.promise : eur.promise,
				),
			}),
			initialPaymentOptions: { currency: "KES", options: OPTIONS },
		});

		const first = client.switchCurrency("USD");
		const second = client.switchCurrency("EUR");
		eur.resolve({
			currency: "EUR",
			subtotal: 1000,
			discount: 0,
			tax: 0,
			total: 1000,
		});
		await second;
		usd.resolve({
			currency: "USD",
			subtotal: 1200,
			discount: 0,
			tax: 0,
			total: 1200,
		});
		await first;

		expect(client.getSnapshot()).toMatchObject({
			currency: "EUR",
			totals: { currency: "EUR", total: 1000 },
		});
		client.destroy();
	});

	it("discards an in-flight attempt poll started before switchCurrency", async () => {
		const pendingPoll = Promise.withResolvers<StablecoinAttemptView | null>();
		const fake = transport({
			attempt: vi.fn(() => pendingPoll.promise),
		});
		const client = createCheckoutClient({
			transport: fake,
			initialPaymentOptions: { currency: "KES", options: OPTIONS },
		});

		const stop = client.pollAttempt();
		await client.switchCurrency("USD");
		pendingPoll.resolve(ATTEMPT);
		await vi.advanceTimersByTimeAsync(0);

		expect(client.getSnapshot()).toMatchObject({
			currency: "USD",
			attempt: null,
		});
		stop();
		client.destroy();
	});
});

describe("createCheckoutClient pollAttempt", () => {
	it("polls every 3 s for two minutes, then every 10 s", async () => {
		const fake = transport();
		const client = createCheckoutClient({ transport: fake });
		client.pollAttempt();
		await vi.advanceTimersByTimeAsync(0);
		expect(fake.attempt).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(2_999);
		expect(fake.attempt).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(fake.attempt).toHaveBeenCalledTimes(2);

		await vi.advanceTimersByTimeAsync(117_000);
		expect(fake.attempt).toHaveBeenCalledTimes(41);

		await vi.advanceTimersByTimeAsync(9_999);
		expect(fake.attempt).toHaveBeenCalledTimes(41);
		await vi.advanceTimersByTimeAsync(1);
		expect(fake.attempt).toHaveBeenCalledTimes(42);
		await vi.advanceTimersByTimeAsync(30_000);
		expect(fake.attempt).toHaveBeenCalledTimes(45);
		client.destroy();
	});

	it("starts one poller however often it is asked and stops only after every caller unsubscribes", async () => {
		const attempt = vi.fn(
			async (): Promise<StablecoinAttemptView | null> => ATTEMPT,
		);
		const fake = transport({ attempt });
		const client = createCheckoutClient({ transport: fake });
		const stopFirst = client.pollAttempt();
		const stopSecond = client.pollAttempt();
		await vi.advanceTimersByTimeAsync(CHECKOUT_POLL_FAST_MS);
		expect(attempt).toHaveBeenCalledTimes(2);

		stopSecond();
		await vi.advanceTimersByTimeAsync(CHECKOUT_POLL_FAST_MS);
		expect(attempt).toHaveBeenCalledTimes(3);

		stopSecond();
		await vi.advanceTimersByTimeAsync(CHECKOUT_POLL_FAST_MS);
		expect(attempt).toHaveBeenCalledTimes(4);

		stopFirst();
		const stoppedAt = attempt.mock.calls.length;
		await vi.advanceTimersByTimeAsync(CHECKOUT_POLL_FAST_MS * 4);
		expect(attempt).toHaveBeenCalledTimes(stoppedAt);
		client.destroy();
	});

	it("never overlaps a slow poll with the next one", async () => {
		const pending = Promise.withResolvers<StablecoinAttemptView | null>();
		const fake = transport({ attempt: vi.fn(() => pending.promise) });
		const client = createCheckoutClient({ transport: fake });
		client.pollAttempt();
		await vi.advanceTimersByTimeAsync(CHECKOUT_POLL_FAST_MS * 5);
		expect(fake.attempt).toHaveBeenCalledTimes(1);
		client.destroy();
	});

	it("notifies on a changed view and not on an identical one", async () => {
		let view: StablecoinAttemptView | null = ATTEMPT;
		const fake = transport({
			attempt: vi.fn(async () => (view ? { ...view } : null)),
		});
		const client = createCheckoutClient({ transport: fake });
		await vi.advanceTimersByTimeAsync(0);
		const listener = vi.fn();
		client.subscribe(listener);

		client.pollAttempt();
		await vi.advanceTimersByTimeAsync(0);
		expect(listener).toHaveBeenCalledTimes(1);
		const first = client.getSnapshot();

		await vi.advanceTimersByTimeAsync(CHECKOUT_POLL_FAST_MS);
		expect(listener).toHaveBeenCalledTimes(1);
		expect(client.getSnapshot()).toBe(first);

		view = { ...ATTEMPT, stage: "detected", txId: "0xabc" };
		await vi.advanceTimersByTimeAsync(CHECKOUT_POLL_FAST_MS);
		expect(listener).toHaveBeenCalledTimes(2);
		expect(client.getSnapshot().attempt).toEqual(view);
		client.destroy();
	});

	it("keeps the view through failures and rate limits", async () => {
		const responses: (() => Promise<StablecoinAttemptView | null>)[] = [
			async () => ATTEMPT,
			async () => {
				throw new Error("429 Too Many Requests");
			},
			async () => {
				throw new TypeError("Failed to fetch");
			},
			async () => ATTEMPT,
		];
		const fake = transport({
			attempt: vi.fn(() => (responses.shift() ?? (async () => ATTEMPT))()),
		});
		const client = createCheckoutClient({ transport: fake });
		await vi.advanceTimersByTimeAsync(0);
		const listener = vi.fn();
		client.subscribe(listener);
		client.pollAttempt();
		await vi.advanceTimersByTimeAsync(0);
		const seen = client.getSnapshot();

		await vi.advanceTimersByTimeAsync(CHECKOUT_POLL_FAST_MS * 3);
		expect(fake.attempt).toHaveBeenCalledTimes(4);
		expect(client.getSnapshot()).toBe(seen);
		expect(listener).toHaveBeenCalledTimes(1);
		client.destroy();
	});

	it("pauses while the page is hidden and polls again when it shows", async () => {
		const page = Object.assign(new EventTarget(), { hidden: false });
		vi.stubGlobal("document", page);
		const fake = transport();
		const client = createCheckoutClient({ transport: fake });
		client.pollAttempt();
		await vi.advanceTimersByTimeAsync(0);
		expect(fake.attempt).toHaveBeenCalledTimes(1);

		page.hidden = true;
		page.dispatchEvent(new Event("visibilitychange"));
		await vi.advanceTimersByTimeAsync(CHECKOUT_POLL_SLOW_MS * 13);
		expect(fake.attempt).toHaveBeenCalledTimes(1);

		page.hidden = false;
		page.dispatchEvent(new Event("visibilitychange"));
		await vi.advanceTimersByTimeAsync(0);
		expect(fake.attempt).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(CHECKOUT_POLL_SLOW_MS);
		expect(fake.attempt).toHaveBeenCalledTimes(3);

		client.destroy();
		page.hidden = true;
		page.dispatchEvent(new Event("visibilitychange"));
		page.hidden = false;
		page.dispatchEvent(new Event("visibilitychange"));
		await vi.advanceTimersByTimeAsync(CHECKOUT_POLL_SLOW_MS * 2);
		expect(fake.attempt).toHaveBeenCalledTimes(3);
	});
	it("leaves options loading when paymentOptions rejects with an AbortError", async () => {
		const fake = transport({
			paymentOptions: vi.fn(async () => {
				throw { name: "AbortError" };
			}),
		});
		const client = createCheckoutClient({ transport: fake });
		await vi.advanceTimersByTimeAsync(0);
		expect(client.getSnapshot().options.status).toBe("loading");
		client.destroy();
	});

	it("recognizes Error, DOMException, and cross-realm AbortError values", () => {
		const err = new Error("aborted");
		err.name = "AbortError";
		expect(isAbortError(err)).toBe(true);
		expect(isAbortError(new DOMException("aborted", "AbortError"))).toBe(true);
		expect(isAbortError({ name: "AbortError" })).toBe(true);
		expect(isAbortError(new Error("network"))).toBe(false);
		expect(isAbortError(null)).toBe(false);
		expect(isAbortError("AbortError")).toBe(false);
	});
});

describe("createCheckoutClient destroy", () => {
	it("aborts every in-flight call and stops polling", async () => {
		const signals: AbortSignal[] = [];
		const record = (signal: AbortSignal) => {
			signals.push(signal);
			return abortable(signal);
		};
		const fake = transport({
			paymentOptions: vi.fn((signal: AbortSignal) => record(signal)),
			switchCurrency: vi.fn((_currency: string, signal: AbortSignal) =>
				record(signal),
			),
			attempt: vi.fn((signal: AbortSignal) => record(signal)),
		});
		const client = createCheckoutClient({ transport: fake });
		const listener = vi.fn();
		client.subscribe(listener);
		client.pollAttempt();
		const switching = client.switchCurrency("USD");
		await vi.advanceTimersByTimeAsync(0);
		expect(signals).toHaveLength(3);
		expect(signals.some((signal) => signal.aborted)).toBe(false);

		const before = client.getSnapshot();
		client.destroy();
		expect(signals.every((signal) => signal.aborted)).toBe(true);
		await expect(switching).rejects.toBeDefined();
		await vi.advanceTimersByTimeAsync(CHECKOUT_POLL_SLOW_MS * 3);
		expect(fake.attempt).toHaveBeenCalledTimes(1);
		expect(client.getSnapshot()).toBe(before);
		expect(listener).not.toHaveBeenCalled();
	});

	it("ignores calls after destroy", async () => {
		const fake = transport();
		const client = createCheckoutClient({ transport: fake });
		client.destroy();
		client.pollAttempt();
		await client.switchCurrency("USD");
		await vi.advanceTimersByTimeAsync(CHECKOUT_POLL_FAST_MS * 2);
		expect(fake.attempt).not.toHaveBeenCalled();
		expect(fake.switchCurrency).not.toHaveBeenCalled();
	});

	it("aborts in-flight pay and reportTransaction calls when destroyed", async () => {
		const signals: AbortSignal[] = [];
		const record = (signal: AbortSignal) => {
			signals.push(signal);
			return abortable(signal);
		};
		const fake = transport({
			pay: vi.fn((_input, signal: AbortSignal) => record(signal)),
			reportTransaction: vi.fn((_input, signal: AbortSignal) => record(signal)),
		});
		const client = createCheckoutClient({
			transport: fake,
			initialPaymentOptions: { currency: "KES", options: OPTIONS },
		});
		const paying = client.transport
			.pay(
				{
					selection: {
						type: "mobile_money",
						network: "mpesa",
						channel: "prompt",
						phone: "0712345678",
					},
					idempotencyKey: "idem_destroy_1",
				},
				new AbortController().signal,
			)
			.then(
				() => "resolved",
				() => "rejected",
			);
		const reporting = client.transport
			.reportTransaction(
				{ attemptId: "att_1", txId: "0xabc" },
				new AbortController().signal,
			)
			.then(
				() => "resolved",
				() => "rejected",
			);
		await vi.advanceTimersByTimeAsync(0);
		expect(signals).toHaveLength(2);
		expect(signals.some((signal) => signal.aborted)).toBe(false);

		client.destroy();
		expect(signals.every((signal) => signal.aborted)).toBe(true);
		expect(await Promise.all([paying, reporting])).toEqual([
			"rejected",
			"rejected",
		]);
	});
});

describe("createCheckoutClient HTTP buyer transport", () => {
	const KES_TOTALS: CheckoutSessionTotals = {
		currency: "KES",
		subtotal: 150_000,
		discount: 0,
		tax: 0,
		total: 150_000,
		lineItems: [
			{
				priceId: "price_pro",
				description: "Pro Plan",
				quantity: 1,
				unitAmount: 150_000,
				amount: 150_000,
				discountAmount: 0,
				taxAmount: 0,
			},
		],
	};

	const USD_TOTALS: CheckoutSessionTotals = {
		currency: "USD",
		subtotal: 1_150,
		discount: 0,
		tax: 0,
		total: 1_150,
		lineItems: [
			{
				priceId: null,
				description: "Pro Plan",
				quantity: 1,
				unitAmount: 1_150,
				amount: 1_150,
				discountAmount: 0,
				taxAmount: 0,
			},
		],
	};

	it("keeps hosted payment options usable when a server omits or sends incomplete branding", async () => {
		const provider = {
			id: "stripe",
			name: "Stripe",
			methods: [{ type: "card", name: "Card" }],
		};
		const option = {
			type: "hosted",
			currency: "USD",
			label: "Card",
			id: "one",
		};
		const client = createCheckoutClient({
			apiURL: "https://shop.example.test/api/billing",
			token: "cs_pub_tok123",
			fetch: async () =>
				Response.json({
					currency: "USD",
					options: [
						{ ...option, provider },
						{
							...option,
							id: "two",
							provider: { ...provider, methods: [null] },
						},
						{ ...option, id: "three" },
					],
				}),
		});
		await vi.advanceTimersByTimeAsync(0);
		expect(client.getSnapshot().options.value).toEqual([
			{ ...option, provider },
			{ ...option, id: "two" },
			{ ...option, id: "three" },
		]);
		client.destroy();
	});

	it("calls only public buyer routes with credentials omit, ETag/304, Idempotency-Key, and updates totals on switch", async () => {
		const requests: Array<{
			url: string;
			method: string;
			credentials: RequestCredentials | undefined;
			headers: Record<string, string>;
		}> = [];
		let attemptCalls = 0;

		const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
			const headers = Object.fromEntries(new Headers(init?.headers).entries());
			requests.push({
				url,
				method: init?.method ?? "GET",
				credentials: init?.credentials,
				headers,
			});

			if (url.endsWith("/payment_options")) {
				return Response.json({
					object: "payment_options",
					currency: "KES",
					amount_subtotal: KES_TOTALS.subtotal,
					amount_discount: KES_TOTALS.discount,
					amount_tax: KES_TOTALS.tax,
					amount_total: KES_TOTALS.total,
					line_items: [
						{
							price_id: "price_pro",
							description: "Pro Plan",
							quantity: 1,
							unit_amount: 150_000,
							amount: 150_000,
							discount_amount: 0,
							tax_amount: 0,
						},
					],
					options: OPTIONS,
				});
			}
			if (url.endsWith("/currency")) {
				return Response.json({
					currency: "USD",
					amount_subtotal: USD_TOTALS.subtotal,
					amount_discount: USD_TOTALS.discount,
					amount_tax: USD_TOTALS.tax,
					amount_total: USD_TOTALS.total,
					line_items: [
						{
							description: "Pro Plan",
							quantity: 1,
							unit_amount: 1_150,
							amount: 1_150,
							discount_amount: 0,
							tax_amount: 0,
						},
					],
				});
			}
			if (url.endsWith("/pay")) {
				return Response.json(
					{
						object: "payment_attempt",
						status: "pending",
						payment_attempt: {
							type: "mobile_money",
							id: "att_mm_1",
							stage: "awaiting_approval",
							network: "mpesa",
							reference: null,
						},
					},
					{ status: 202 },
				);
			}
			if (url.endsWith("/attempt")) {
				attemptCalls += 1;
				if (attemptCalls === 1) {
					return Response.json(
						{
							object: "payment_attempt",
							attempt: {
								type: "mobile_money",
								id: "att_mm_1",
								stage: "awaiting_approval",
								network: "mpesa",
								reference: null,
							},
						},
						{ headers: { ETag: 'W/"etag-1"' } },
					);
				}
				if (attemptCalls === 2) {
					expect(headers["if-none-match"]).toBe('W/"etag-1"');
					return new Response(null, { status: 304 });
				}
				if (attemptCalls === 3) {
					return new Response(null, { status: 429 });
				}
				return Response.json(
					{
						object: "payment_attempt",
						attempt: {
							type: "mobile_money",
							id: "att_mm_1",
							stage: "succeeded",
							network: "mpesa",
							reference: "MPESA1234",
						},
					},
					{ headers: { ETag: 'W/"etag-2"' } },
				);
			}
			return new Response("not found", { status: 404 });
		});

		const client = createCheckoutClient({
			apiURL: "https://shop.example.test/api/billing/",
			token: "cs_pub_tok123",
			fetch: fetchMock,
		});
		await vi.advanceTimersByTimeAsync(0);

		expect("confirm" in client.transport).toBe(false);
		expect("payWithPhone" in client.transport).toBe(false);
		expect(client.getSnapshot().totals).toEqual(KES_TOTALS);

		const listener = vi.fn();
		client.subscribe(listener);

		await client.transport.pay(
			{
				selection: {
					type: "mobile_money",
					network: "mpesa",
					channel: "prompt",
					phone: "0712345678",
				},
				idempotencyKey: "idem_press_1",
			},
			new AbortController().signal,
		);
		await client.transport.pay(
			{
				selection: {
					type: "mobile_money",
					network: "mpesa",
					channel: "prompt",
					phone: "0712345678",
				},
				idempotencyKey: "idem_press_1",
			},
			new AbortController().signal,
		);

		client.pollAttempt();
		await vi.advanceTimersByTimeAsync(0);
		expect(listener).toHaveBeenCalledTimes(1);
		const snapAfterFirst = client.getSnapshot();

		await vi.advanceTimersByTimeAsync(CHECKOUT_POLL_FAST_MS);
		expect(client.getSnapshot()).toBe(snapAfterFirst);
		expect(listener).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(CHECKOUT_POLL_FAST_MS);
		expect(client.getSnapshot()).toBe(snapAfterFirst);
		expect(listener).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(CHECKOUT_POLL_FAST_MS);
		expect(listener).toHaveBeenCalledTimes(2);
		expect(client.getSnapshot().attempt).toEqual({
			type: "mobile_money",
			id: "att_mm_1",
			stage: "succeeded",
			network: "mpesa",
			reference: "MPESA1234",
			expiresAt: null,
			serverTime: null,
		});

		await client.switchCurrency("USD");
		expect(client.getSnapshot().currency).toBe("USD");
		expect(client.getSnapshot().totals).toEqual(USD_TOTALS);

		expect(requests.every((req) => req.credentials === "omit")).toBe(true);
		expect(
			requests.every((req) =>
				req.url.startsWith(
					"https://shop.example.test/api/billing/checkout/sessions/public/cs_pub_tok123/",
				),
			),
		).toBe(true);
		const payRequests = requests.filter((req) => req.url.endsWith("/pay"));
		expect(payRequests).toHaveLength(2);
		expect(payRequests.map((req) => req.headers["idempotency-key"])).toEqual([
			"idem_press_1",
			"idem_press_1",
		]);
		client.destroy();
	});

	it("returns complete for zero-amount sessions, reads body.attempt, clears stale attempts, and rejects missing stablecoin attempts", async () => {
		let payCall = 0;
		const fetchMock = vi.fn(async (input: string) => {
			const url = new URL(input);
			if (url.pathname.endsWith("/payment_options")) {
				return Response.json({ currency: "KES", options: OPTIONS });
			}
			if (url.pathname.endsWith("/pay")) {
				payCall += 1;
				if (payCall === 1) {
					return Response.json({
						attempt: {
							type: "stablecoin",
							id: "att_sc_1",
							stage: "awaiting_transfer",
							network: "base",
							asset: "USDC",
							amount: "1000000",
							remaining: "1000000",
							decimals: 6,
							address: "0x8ba1f109551bD432803012645Ac136ddd64DBA72",
							payment_uri: null,
							expires_at: "2026-11-18T12:15:00.000Z",
							server_time: "2026-11-18T12:00:00.000Z",
							tx_id: null,
							network_delayed: false,
						},
					});
				}
				if (payCall === 2 || payCall === 3) {
					return Response.json({
						status: "not_required",
						checkout_session_status: "COMPLETE",
					});
				}
				if (payCall === 4)
					return Response.json({
						status: "not_required",
						checkout_session_status: "OPEN",
					});
				return Response.json({ status: "pending" });
			}
			if (url.pathname.endsWith("/attempt")) {
				return new Response(null, { status: 304 });
			}
			return new Response("not found", { status: 404 });
		});

		const client = createCheckoutClient({
			apiURL: "https://shop.example.test/api/billing",
			token: "cs_pub_zero_1",
			fetch: fetchMock,
		});
		await vi.advanceTimersByTimeAsync(0);

		const scRes = await client.transport.pay(
			{
				selection: {
					type: "stablecoin",
					network: "base",
					asset: "USDC",
					channel: "manual",
				},
				idempotencyKey: "idem_sc_1",
			},
			new AbortController().signal,
		);
		expect(scRes.nextAction.type).toBe("send_transfer");

		const zeroRes = await client.transport.pay(
			{
				selection: {
					type: "mobile_money",
					network: "mpesa",
					channel: "prompt",
					phone: "0712345678",
				},
				idempotencyKey: "idem_zero_1",
			},
			new AbortController().signal,
		);
		expect(zeroRes).toEqual({ nextAction: { type: "complete" } });
		expect(
			await client.transport.attempt(new AbortController().signal),
		).toBeNull();

		const reserve = (idempotencyKey: string) =>
			client.transport.pay(
				{
					selection: {
						type: "stablecoin",
						network: "base",
						asset: "USDC",
						channel: "manual",
					},
					idempotencyKey,
				},
				new AbortController().signal,
			);
		expect(await reserve("idem_sc_zero")).toEqual({
			nextAction: { type: "complete" },
		});
		for (const key of ["idem_sc_open", "idem_sc_bad"]) {
			await expect(reserve(key)).rejects.toThrow(
				"Checkout pay did not return a stablecoin attempt.",
			);
		}

		client.destroy();
	});

	it("preserves every CHECKOUT_DEFAULTS string unchanged", () => {
		expect(CHECKOUT_DEFAULTS).toEqual({
			amountPaidLabel: "Amount paid",
			applyLabel: "Apply",
			backLabel: "Back",
			businessLabel: "I'm purchasing as a business",
			contactHeading: "Contact information",
			continueLabel: "Continue",
			currencySwitchFailedMessage: "The payment method could not be changed.",
			discountAppliedMessage: "Discount applied",
			discountLabel: "Add discount code",
			discountPlaceholder: "Discount code",
			discountRemovedMessage: "Discount removed",
			discountRowLabel: "Discount",
			emailInvalidMessage: "Enter a valid email address.",
			emailLabel: "Email",
			emailPlaceholder: "",
			emailRequiredMessage: "Enter your email.",
			failureMessage: "The payment did not go through.",
			firstNameLabel: "First name",
			firstNameRequiredMessage: "Enter your first name.",
			invalidMessage: "Use digits, spaces and + only.",
			kenyanPhoneMessage:
				"Enter a Kenyan mobile number as +254 followed by 9 digits",
			lastNameLabel: "Last name",
			lastNameRequiredMessage: "Enter your last name.",
			mobileMoneyLabel: "Mobile money",
			networkLabel: "Network",
			noPaymentRequiredTitle: "No payment required",
			checkoutCompleteTitle: "Checkout complete",
			orderTitle: "Order summary",
			paidLabel: "Paid",
			paidWithLabel: "Paid with",
			payLabel: "Pay",
			paymentHeading: "Payment method",
			paymentMethodsLoadingMessage: "Loading payment methods.",
			paymentSuccessTitle: "Payment successful",
			paymentUnavailableMessage: "Payment is not available right now.",
			pendingLabel: "Processing",
			phoneLabel: "Phone number",
			phonePlaceholder: "07XX XXX XXX",
			quantityLabel: "Qty {quantity}",
			referenceLabel: "Reference",
			removeDiscountLabel: "Remove discount {code}",
			requiredMessage: "Enter your phone number.",
			retryLabel: "Try again",
			stablecoinLabel: "Stablecoins",
			promptPinHint:
				"Enter the {network} PIN on the phone prompt. Checkout never asks for the PIN.",
			promptTimeLeftLabel: "Time left to approve: {time}",
			promptConfirmingLabel: "Waiting for {network} to confirm",
			promptNotConfirmedMessage: "{network} did not confirm the payment.",
			resendPromptLabel: "Send the prompt again",
			subscribeLabel: "Subscribe",
			subscriptionSuccessTitle: "Subscription started",
			totalsLoadingMessage: "Loading the order total.",
			totalsUnavailableMessage: "The order total is not available right now.",
			unnamedMerchant: "the merchant",
		});
	});

	it("sends payment_method on kind='pay' including saved method { id }", async () => {
		const postedBodies: unknown[] = [];
		const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
			const url = new URL(input);
			if (url.pathname.endsWith("/payment_options")) {
				return Response.json({
					currency: "KES",
					amount_total: 150000,
					options: OPTIONS,
					prefill: {
						contact: "A••• W••• · a•••@•••",
						saved_method: {
							id: "invoice_phone_99",
							label: "M-PESA",
							detail: "07••••5678",
						},
					},
				});
			}
			if (url.pathname === "/api/billing/pay/pay_tok_saved") {
				postedBodies.push(JSON.parse(String(init?.body ?? "{}")));
				return Response.json(
					{
						object: "payment_attempt",
						status: "pending",
						payment_attempt: {
							type: "mobile_money",
							id: "att_saved_1",
							stage: "awaiting_approval",
							network: "mpesa",
							reference: null,
						},
					},
					{ status: 202 },
				);
			}
			return new Response("not found", { status: 404 });
		});

		const client = createCheckoutClient({
			apiURL: "https://shop.example.test/api/billing",
			token: "pay_tok_saved",
			kind: "pay",
			fetch: fetchMock,
		});
		await vi.advanceTimersByTimeAsync(0);

		expect(postedBodies).toEqual([]);
		expect(client.getSnapshot().totals?.invoicePrefill).toEqual({
			contact: "A••• W••• · a•••@•••",
			savedMethod: {
				id: "invoice_phone_99",
				label: "M-PESA",
				detail: "07••••5678",
			},
		});
		const res = await client.transport.pay(
			{
				selection: { id: "invoice_phone_99" },
				idempotencyKey: "idem_saved_1",
			},
			new AbortController().signal,
		);
		expect(res).toEqual({ nextAction: { type: "approve_on_phone" } });
		expect(postedBodies).toEqual([
			{
				selection: { id: "invoice_phone_99" },
				payment_method: { id: "invoice_phone_99" },
			},
		]);
		client.destroy();
	});
});

describe("shared checkout submission", () => {
	const payment = {
		email: "amina@example.test",
		firstName: "Amina",
		lastName: "Wanjiru",
		phoneNumber: "0712345678",
		network: "mpesa",
		paymentMethod: "mobile_money",
		business: false,
	};
	it("gives the next submission a fresh key after a definitive refusal", async () => {
		const keys: string[] = [];
		const client = createCheckoutClient({
			apiURL: "https://example.test",
			token: "cs_pub_test",
			initialPaymentOptions: { currency: "KES", options: OPTIONS },
			fetch: async (_, init) => {
				keys.push(new Headers(init?.headers).get("Idempotency-Key")!);
				return Response.json({
					object: "payment_attempt",
					status: "failed",
					error: { code: "DECLINED", message: "Declined" },
				});
			},
		});
		const submission = createCheckoutSubmission();
		const notify = vi.fn();
		submission.pay(client, payment, null, notify);
		await vi.advanceTimersByTimeAsync(0);
		expect(notify).toHaveBeenLastCalledWith({
			type: "HOST_FAILED",
			promptEnded: false,
		});
		expect(submission.retry(client, notify)).toBe(false);
		submission.pay(client, payment, null, notify);
		await vi.advanceTimersByTimeAsync(0);
		expect(keys).toHaveLength(2);
		expect(keys[1]).not.toBe(keys[0]);
		submission.reset();
		client.destroy();
	});
	it("retries an uncertain request with the same key until the customer or selection changes", async () => {
		const pay = vi.fn(async (_input: CheckoutPayInput) => {
			throw new Error("unknown result");
		});
		const client = createCheckoutClient({ transport: transport({ pay }) });
		const submission = createCheckoutSubmission();
		const notify = vi.fn();
		submission.pay(client, payment, null, notify);
		await vi.advanceTimersByTimeAsync(0);
		expect(notify).toHaveBeenLastCalledWith({
			type: "HOST_FAILED",
			promptEnded: false,
		});
		expect(submission.retry(client, notify)).toBe(true);
		submission.pay(
			client,
			{ ...payment, email: "new@example.test" },
			null,
			notify,
		);
		submission.pay(client, payment, "pm_1", notify);
		const calls = pay.mock.calls.map(([input]) => input);
		expect(calls[1]).toEqual(calls[0]);
		expect(new Set(calls.map((input) => input.idempotencyKey)).size).toBe(3);
		expect(calls[3]?.selection).toEqual({ id: "pm_1" });
		submission.invalidate();
		expect(submission.retry(client, notify)).toBe(false);
		submission.reset();
		client.destroy();
	});
	it("ignores a completion returned after unmount even if transport ignores abort", async () => {
		const late = Promise.withResolvers<CheckoutPayResult>();
		const client = createCheckoutClient({
			transport: transport({ pay: () => late.promise }),
		});
		const submission = createCheckoutSubmission();
		const notify = vi.fn();
		submission.pay(client, payment, null, notify);
		submission.reset();
		late.resolve({ nextAction: { type: "complete" } });
		await vi.advanceTimersByTimeAsync(0);
		expect(notify).toHaveBeenCalledTimes(1);
		expect(submission.retry(client, notify)).toBe(false);
		client.destroy();
	});
	it("discards a previous poll that resolves after a new attempt starts", async () => {
		const late = Promise.withResolvers<StablecoinAttemptView>();
		const attempt = vi
			.fn(async () => ATTEMPT)
			.mockImplementationOnce(() => late.promise);
		const client = createCheckoutClient({ transport: transport({ attempt }) });
		const stop = client.pollAttempt();
		stop();
		const end = client.pollAttempt();
		await vi.advanceTimersByTimeAsync(0);
		late.resolve({ ...ATTEMPT, id: "stale" });
		await vi.advanceTimersByTimeAsync(0);
		expect(client.getSnapshot().attempt?.id).toBe(ATTEMPT.id);
		end();
		client.destroy();
	});
});
