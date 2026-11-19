import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
	CheckoutPaymentOption,
	CheckoutTransport,
	StablecoinAttemptView,
} from "../src/checkout-client";
import {
	CHECKOUT_POLL_FAST_MS,
	CHECKOUT_POLL_SLOW_MS,
	createCheckoutClient,
} from "../src/checkout-client-store";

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

	it("starts one poller however often it is asked", async () => {
		const fake = transport();
		const client = createCheckoutClient({ transport: fake });
		client.pollAttempt();
		client.pollAttempt();
		await vi.advanceTimersByTimeAsync(CHECKOUT_POLL_FAST_MS);
		expect(fake.attempt).toHaveBeenCalledTimes(2);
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
});
