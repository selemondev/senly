import { ApiError } from "@senly/errors";
import { describe, expect, test, vi } from "vitest";

import type { AttemptRoundReader } from "@/core/payments/attempts/attempt-rounds";
import { resolveConfirm } from "@/core/payments/attempts/resolve-confirm";
import type {
	InboundRoute,
	PaymentProviderAdapter,
	ProviderAsset,
	ProviderNetwork,
	ProviderNetworkBase,
} from "@/core/payments/contract";
import {
	refuseAmountOffStep,
	refuseUnchargeableAmount,
} from "@/core/payments/money-scale";
import type {
	PaymentMethodRouter,
	PaymentSelection,
} from "@/core/payments/payment-method-router";
import {
	ProviderRegistrationError,
	ProviderRegistry,
} from "@/core/payments/provider-registry";
import type { PaymentAttemptRecord } from "@/core/types/context";
import { createDarajaRegistry } from "@/test-support/daraja";

const asset = (
	unit: string,
	overrides: Partial<ProviderAsset> = {},
): ProviderAsset => ({
	id: unit,
	symbol: unit,
	decimals: 2,
	unit,
	step: 100n,
	min: 100n,
	max: 25_000_000n,
	...overrides,
});

const network = (
	id: string,
	flow: ProviderNetwork["flow"],
	assets: readonly ProviderAsset[],
): ProviderNetwork => {
	const base: ProviderNetworkBase = {
		id,
		slug: id,
		name: id.toUpperCase(),
		family: id,
		methodType: flow === "PUSH_PROMPT" ? "mobile_money" : "stablecoin",
		testnet: false,
		payer:
			flow === "PUSH_PROMPT"
				? { type: "phone", prefixes: ["254"] }
				: { type: "address" },
		accounts: [],
		acceptsUnsolicited: false,
		expectedWaitSeconds: { min: 1, max: 60 },
		explorerName: null,
		explorerTxTemplate: null,
	};
	if (flow === "PUSH_PROMPT") return { ...base, flow, assets };
	return {
		...base,
		flow,
		assets,
		window: {
			expiresAfterMs: 1,
			minExpiresAfterMs: 1,
			watchGraceMs: 1,
			minWatchGraceMs: 1,
		},
	};
};

const callback = (path: string): InboundRoute => ({
	method: "POST",
	path,
	network: "mpesa",
	handle: async () => ({ type: "ignored", reason: "duplicate" }),
});

const unusedPort = (): never => {
	throw new Error("The router never calls this port");
};

const adapter = (
	id: string,
	networks: readonly ProviderNetwork[],
	routes: readonly InboundRoute[] = [],
): PaymentProviderAdapter => ({
	id,
	describe: () => ({
		networks,
		refunds: "none",
		partialRefunds: false,
		timing: {
			checksAfterMs: [],
			checkEveryMs: 1,
			hintChecksAfterMs: [],
			unknownOutcomeFailAfterMs: null,
			silentQueryAfterMs: null,
			promptExpiresAfterMs: null,
			promptWatchAfterMs: null,
			receiptChecksAfterMs: {},
		},
	}),
	collect: {
		normalizePayer: (networkId: string, value: string) =>
			networkId === "base"
				? value
				: /^\+?2547\d{8}$/.test(value)
					? value.replace(/^\+/, "")
					: null,
		prepare: unusedPort,
		send: unusedPort,
		query: unusedPort,
		lookup: unusedPort,
	},
	inbound: {
		routes: Object.fromEntries(routes.map((route) => [route.path, route])),
		verify: async () => "trusted",
	},
	observe: {
		streams: () =>
			networks.flatMap(({ id: stream, flow }) =>
				flow === "PAYER_TRANSFER"
					? [
							{
								id: stream,
								network: stream,
								activeEveryMs: 1,
								idleEveryMs: 1,
								historyMs: null,
							},
						]
					: [],
			),
		head: unusedPort,
		scan: unusedPort,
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
	check: unusedPort,
});

const mpesa = adapter(
	"mpesa-co",
	[network("mpesa", "PUSH_PROMPT", [asset("KES")])],
	[callback("/mpesa/callback")],
);
const airtel = adapter("airtel-co", [
	network("airtel", "PUSH_PROMPT", [asset("KES", { min: 1_000n })]),
]);
const base = adapter("base-co", [
	network("base", "PAYER_TRANSFER", [
		asset("KES", {
			id: "ckes-base",
			symbol: "cKES",
			decimals: 18,
			step: 1n,
			min: 1n,
			max: null,
		}),
		asset("KES", {
			id: "kesx-base",
			symbol: "KESX",
			decimals: 18,
			step: 1n,
			min: 1n,
			max: null,
		}),
	]),
]);
const mtn = adapter("mtn-co", [
	network("mtn", "PUSH_PROMPT", [asset("KES", { step: 1n, min: 1n })]),
]);

const routerOf = (...adapters: PaymentProviderAdapter[]) => {
	const registry = new ProviderRegistry();
	for (const member of adapters) registry.register(member);
	return registry.router();
};

const select = (
	type: PaymentSelection["type"],
	networkId: string,
	assetId: string | null,
	payer: string | null,
): PaymentSelection => ({
	type,
	network: networkId,
	asset: assetId,
	payer,
	channel: "checkout",
});

const outcome = (
	router: PaymentMethodRouter,
	selection: PaymentSelection,
	currency: string,
) => {
	try {
		const route = router.route(selection, { currency, testClock: false });
		return `${route.provider}/${route.network.id}/${route.asset.id}/${route.flow}/${route.payer}`;
	} catch (error) {
		if (error instanceof ApiError) return error.errorCode;
		throw error;
	}
};

const PHONE = "254712345678";

const cases: ReadonlyArray<
	[string, PaymentSelection, string, Record<1 | 2 | 4, string>]
> = [
	[
		"M-PESA with a phone",
		select("mobile_money", "mpesa", null, PHONE),
		"KES",
		{
			1: `mpesa-co/mpesa/KES/PUSH_PROMPT/${PHONE}`,
			2: `mpesa-co/mpesa/KES/PUSH_PROMPT/${PHONE}`,
			4: `mpesa-co/mpesa/KES/PUSH_PROMPT/${PHONE}`,
		},
	],
	[
		"Airtel by asset symbol",
		select("mobile_money", "airtel", "KES", `+${PHONE}`),
		"KES",
		{
			1: "PAYMENT_METHOD_INACTIVE",
			2: `airtel-co/airtel/KES/PUSH_PROMPT/${PHONE}`,
			4: `airtel-co/airtel/KES/PUSH_PROMPT/${PHONE}`,
		},
	],
	[
		"cKES on Base by asset id",
		select("stablecoin", "base", "ckes-base", "0xabc"),
		"KES",
		{
			1: "PAYMENT_METHOD_INACTIVE",
			2: "PAYMENT_METHOD_INACTIVE",
			4: "base-co/base/ckes-base/PAYER_TRANSFER/0xabc",
		},
	],
	[
		"KESX on Base by symbol, no payer",
		select("stablecoin", "base", "KESX", null),
		"KES",
		{
			1: "PAYMENT_METHOD_INACTIVE",
			2: "PAYMENT_METHOD_INACTIVE",
			4: "base-co/base/kesx-base/PAYER_TRANSFER/null",
		},
	],
	[
		"Base with no asset when it holds two",
		select("stablecoin", "base", null, null),
		"KES",
		{
			1: "PAYMENT_METHOD_INACTIVE",
			2: "PAYMENT_METHOD_INACTIVE",
			4: "PAYMENT_METHOD_INACTIVE",
		},
	],
	[
		"M-PESA named as a stablecoin",
		select("stablecoin", "mpesa", null, PHONE),
		"KES",
		{
			1: "PAYMENT_METHOD_INACTIVE",
			2: "PAYMENT_METHOD_INACTIVE",
			4: "PAYMENT_METHOD_INACTIVE",
		},
	],
	[
		"M-PESA without a phone",
		select("mobile_money", "mpesa", null, null),
		"KES",
		{
			1: "PAYMENT_PAYER_INVALID",
			2: "PAYMENT_PAYER_INVALID",
			4: "PAYMENT_PAYER_INVALID",
		},
	],
	[
		"M-PESA with a malformed phone",
		select("mobile_money", "mpesa", null, "0712"),
		"KES",
		{
			1: "PAYMENT_PAYER_INVALID",
			2: "PAYMENT_PAYER_INVALID",
			4: "PAYMENT_PAYER_INVALID",
		},
	],
	[
		"M-PESA for a USD intent",
		select("mobile_money", "mpesa", null, PHONE),
		"USD",
		{
			1: "PAYMENT_METHOD_NOT_SUPPORTED_FOR_INVOICE",
			2: "PAYMENT_METHOD_NOT_SUPPORTED_FOR_INVOICE",
			4: "PAYMENT_METHOD_NOT_SUPPORTED_FOR_INVOICE",
		},
	],
	[
		"MTN by its only asset",
		select("mobile_money", "mtn", null, PHONE),
		"KES",
		{
			1: "PAYMENT_METHOD_INACTIVE",
			2: "PAYMENT_METHOD_INACTIVE",
			4: `mtn-co/mtn/KES/PUSH_PROMPT/${PHONE}`,
		},
	],
	[
		"a network this core does not know",
		select("mobile_money", "telebirr", null, PHONE),
		"KES",
		{
			1: "PAYMENT_METHOD_INACTIVE",
			2: "PAYMENT_METHOD_INACTIVE",
			4: "PAYMENT_METHOD_INACTIVE",
		},
	],
];

const registries = {
	1: () => routerOf(mpesa),
	2: () => routerOf(mpesa, airtel),
	4: () => routerOf(mpesa, airtel, base, mtn),
} as const;

describe("payment-method router", () => {
	for (const size of [1, 2, 4] as const) {
		test.each(cases)(
			`with ${size} provider(s), %s resolves to one route or the expected code`,
			(_name, selection, currency, expected) => {
				expect(outcome(registries[size](), selection, currency)).toBe(
					expected[size],
				);
			},
		);
	}

	test("a configured phone network routes and stores local and international spellings as the same payer", async () => {
		const registry = await createDarajaRegistry();
		try {
			const router = registry.router();
			const route = (phone: string) =>
				router.route(select("mobile_money", "mpesa", null, phone), {
					currency: "KES",
					testClock: false,
				});
			for (const value of ["0708374149", "254708374149", "+254708374149"]) {
				expect(route(value).payer).toBe("+254708374149");
				expect(router.storedPayer("mpesa", { type: "phone", value })).toBe(
					"+254708374149",
				);
			}
			expect(() => route("123")).toThrow(
				expect.objectContaining({ errorCode: "PAYMENT_PAYER_INVALID" }),
			);
		} finally {
			registry.shutdown();
		}
	});

	test("route reads no clock and returns the same route for the same selection", () => {
		const router = registries[4]();
		const now = vi.spyOn(Date, "now");
		const selection = select("mobile_money", "mpesa", null, PHONE);

		const first = router.route(selection, {
			currency: "KES",
			testClock: false,
		});
		const second = router.route(selection, {
			currency: "KES",
			testClock: false,
		});

		expect(now).not.toHaveBeenCalled();
		now.mockRestore();
		expect(second).toEqual(first);
		expect(
			router.route(
				{ ...selection, channel: "x402" },
				{ currency: "KES", testClock: false },
			),
		).toEqual(first);
	});

	test("byNetwork and byStream return null for an unknown key", () => {
		const router = registries[4]();

		expect(router.byNetwork("telebirr")).toBeNull();
		expect(router.byStream("base-co", "solana")).toBeNull();
		expect(router.byStream("mtn-co", "base")).toBeNull();
		expect(router.byNetwork("base")?.adapter.id).toBe("base-co");
		expect(router.byStream("base-co", "base")?.id).toBe("base-co");
		expect(router.byInboundPath("POST", "/mpesa/callback")).toMatchObject({
			adapter: { id: "mpesa-co" },
			currency: "KES",
		});
		expect(router.byInboundPath("POST", "/airtel/callback")).toBeNull();
	});

	test("a twin's inbound path resolves only for test-clock traffic", () => {
		const router = new ProviderRegistry()
			.register(airtel)
			.registerTwin(mpesa)
			.router();

		expect(router.byInboundPath("POST", "/mpesa/callback")).toBeNull();
		expect(
			router.byInboundPath("POST", "/mpesa/callback", { testClock: true })
				?.adapter.id,
		).toBe("mpesa-co");
		expect(
			router.byInboundPath("GET", "/mpesa/callback", { testClock: true }),
		).toBeNull();
	});

	test("the router is frozen and the registry refuses a provider after it is built", () => {
		const registry = new ProviderRegistry().register(mpesa);
		const router = registry.router();

		expect(Object.isFrozen(router)).toBe(true);
		expect(
			Object.isFrozen(
				router.options({
					currency: "KES",
					alternateCurrencies: [],
					testClock: false,
				}),
			),
		).toBe(true);
		expect(registry.router()).toBe(router);
		expect(() => registry.register(airtel)).toThrow(ProviderRegistrationError);
		expect(() => registry.registerTwin(airtel)).toThrow(
			ProviderRegistrationError,
		);
		expect(router.byNetwork("airtel")).toBeNull();
	});

	test("options for a KES scope with M-PESA active equals today's list, and a currency with no asset adds none", async () => {
		expect(
			(await createDarajaRegistry()).router().options({
				currency: "KES",
				alternateCurrencies: [],
				testClock: false,
			}),
		).toEqual([
			{
				type: "mobile_money",
				provider: "daraja",
				network: "mpesa",
				name: "M-PESA",
				asset: "KES",
				symbol: "KES",
				decimals: 2,
				currency: "KES",
				payer: "phone",
				flow: "PUSH_PROMPT",
			},
		]);
		expect(
			registries[4]()
				.options({
					currency: "KES",
					alternateCurrencies: ["USD"],
					testClock: false,
				})
				.map(({ network: id, asset: assetId, currency }) =>
					[id, assetId, currency].join(" "),
				),
		).toEqual([
			"mpesa KES KES",
			"airtel KES KES",
			"base ckes-base KES",
			"base kesx-base KES",
			"mtn KES KES",
		]);
	});

	test("amountRules returns the finest step of the currency's assets and no other field", () => {
		expect(registries[1]().amountRules("KES")).toEqual({ step: 100 });
		expect(registries[4]().amountRules("KES")).toEqual({ step: 1 });
	});

	test("advertises only exact minor-unit steps when the provider uses finer units", () => {
		const finer = asset("KWD", { decimals: 4, step: 6n, min: 6n, max: null });
		const router = routerOf(
			adapter("example", [network("example", "PUSH_PROMPT", [finer])]),
		);
		expect(router.amountRules("KWD")).toEqual({ step: 3 });
		expect(router.amountRulesForProvider("example", "KWD")).toEqual({
			step: 3,
			min: 1,
			max: null,
		});
		expect(() => refuseUnchargeableAmount(1, finer)).toThrow(
			expect.objectContaining({
				context: { param: "amount", amount: 1, step: 3, minimum: 1 },
			}),
		);
		expect(() => refuseUnchargeableAmount(3, finer)).not.toThrow();
	});

	test("amountRulesForProvider keeps each provider's own step, min and max alongside finer assets", () => {
		const router = registries[4]();
		expect(router.amountRules("KES")).toEqual({ step: 1 });
		expect(router.amountRulesForProvider("mpesa-co", "KES")).toEqual({
			step: 100,
			min: 100,
			max: 25_000_000,
		});
		expect(router.amountRulesForProvider("base-co", "KES")).toEqual({
			step: 1,
			min: 1,
			max: null,
		});
		expect(router.amountRulesForProvider("unknown", "KES")).toBeNull();
	});

	test("amountRules falls back to whole shillings for KES and 1 minor unit for USD when no provider carries the currency", () => {
		const router = new ProviderRegistry().router();
		expect(router.amountRules("KES")).toEqual({ step: 100 });
		expect(router.amountRules("USD")).toEqual({ step: 1 });
	});

	test("a test-clock intent routes to the twin while the provider is inactive", () => {
		const registry = new ProviderRegistry().registerTwin(mpesa);
		const selection = select("mobile_money", "mpesa", null, PHONE);

		expect(outcome(registry.router(), selection, "KES")).toBe(
			"PAYMENT_METHOD_INACTIVE",
		);
		expect(
			registry.router().route(selection, { currency: "KES", testClock: true })
				.simulated,
		).toBe(true);
	});

	test("storedPayer writes a payer the way route does for a live, twin or retired owner and keeps one the owner does not take", () => {
		const phone = { type: "phone" as const, value: `+${PHONE}` };
		const stored = (registry: ProviderRegistry) =>
			registry.router().storedPayer("mpesa", phone);
		const live = new ProviderRegistry().register(mpesa).router();

		expect({
			live: stored(new ProviderRegistry().register(mpesa)),
			twin: stored(new ProviderRegistry().registerTwin(mpesa)),
			retired: stored(new ProviderRegistry().registerRetired(mpesa)),
			unowned: stored(new ProviderRegistry()),
			refused: live.storedPayer("mpesa", { type: "phone", value: "+1555" }),
			otherType: live.storedPayer("mpesa", {
				type: "address",
				value: `+${PHONE}`,
			}),
		}).toEqual({
			live: PHONE,
			twin: PHONE,
			retired: PHONE,
			unowned: `+${PHONE}`,
			refused: "+1555",
			otherType: `+${PHONE}`,
		});
	});
});

describe("amount checks split by when the method is known", () => {
	const registry = new ProviderRegistry().register(mpesa).register(airtel);
	const reader: AttemptRoundReader = {
		listPaymentAttemptsForIntent: async () => [],
		lockPaymentAttemptsForIntent: async () => [],
		findPaymentIntentLatestAttemptId: async () => null,
	};
	const confirmWith = (provider: string, amount: number) =>
		resolveConfirm(
			{ paymentRegistry: registry, internalAdapter: reader },
			{
				intent: { id: null, amount, currency: "KES", test_clock_id: null },
				paymentMethod: { provider, phone: PHONE },
			},
		).then(
			(route) => route.network.id,
			(error: ApiError) => error.errorCode,
		);

	test("an amount below Airtel's minimum passes the pre-method step check and reaches resolveConfirm", async () => {
		const rules = registry.router().amountRules("KES");

		expect(() => refuseAmountOffStep(500, "KES", rules)).not.toThrow();
		expect(() => refuseAmountOffStep(30_000_000, "KES", rules)).not.toThrow();
		expect(() => refuseAmountOffStep(550, "KES", rules)).toThrow(
			expect.objectContaining({ errorCode: "INVALID_AMOUNT" }),
		);
		expect(await confirmWith("mpesa-co", 500)).toBe("mpesa");
		expect(await confirmWith("airtel-co", 500)).toBe("INVALID_AMOUNT");
		expect(await confirmWith("mpesa-co", 30_000_000)).toBe(
			"PAYMENT_AMOUNT_EXCEEDS_LIMIT",
		);
	});
});

describe("resolveConfirm", () => {
	const intent = (amount: number) => ({
		id: "pi_1",
		amount,
		currency: "KES",
		test_clock_id: null,
	});
	// SAFETY: the live-attempt check reads only id, flow, status, sent_at and raw from an attempt.
	const liveAttempt = {
		id: "pat_live",
		flow: "PUSH_PROMPT",
		status: "PENDING",
		sent_at: new Date(0),
		raw: {},
	} as PaymentAttemptRecord;
	const readerWith = (attempts: PaymentAttemptRecord[]) => ({
		listPaymentAttemptsForIntent: vi.fn(async () => attempts),
		lockPaymentAttemptsForIntent: vi.fn(async () => attempts),
		findPaymentIntentLatestAttemptId: vi.fn(async () => null),
	});
	const confirm = (
		registry: ProviderRegistry,
		reader: AttemptRoundReader,
		amount: number,
		phone: string | null,
		provider = "mpesa-co",
	) =>
		resolveConfirm(
			{ paymentRegistry: registry, internalAdapter: reader },
			{ intent: intent(amount), paymentMethod: { provider, phone } },
		).then(
			(route) => route.network.id,
			(error: ApiError) => error.errorCode,
		);

	test("runs wire normalisation, routing, the amount check and the live-attempt check in that order", async () => {
		const registry = new ProviderRegistry().register(mpesa);
		const reader = readerWith([liveAttempt]);

		expect(await confirm(registry, reader, 30_000_000, null, "airtel-co")).toBe(
			"PAYMENT_PROVIDER_NOT_SUPPORTED",
		);
		expect(await confirm(registry, reader, 30_000_000, "0712")).toBe(
			"PAYMENT_PAYER_INVALID",
		);
		expect(await confirm(registry, reader, 30_000_000, PHONE)).toBe(
			"PAYMENT_AMOUNT_EXCEEDS_LIMIT",
		);
		expect(reader.listPaymentAttemptsForIntent).not.toHaveBeenCalled();
		expect(await confirm(registry, reader, 150_000, PHONE)).toBe(
			"PAYMENT_INTENT_ALREADY_PROCESSING",
		);
		expect(await confirm(registry, readerWith([]), 150_000, PHONE)).toBe(
			"mpesa",
		);
	});

	test("refuses an amount outside the routed network's min or max", async () => {
		const registry = new ProviderRegistry().register(airtel);
		const reader = readerWith([]);

		expect(await confirm(registry, reader, 500, PHONE, "airtel-co")).toBe(
			"INVALID_AMOUNT",
		);
		expect(
			await confirm(registry, reader, 25_000_100, PHONE, "airtel-co"),
		).toBe("PAYMENT_AMOUNT_EXCEEDS_LIMIT");
		expect(await confirm(registry, reader, 1_000, PHONE, "airtel-co")).toBe(
			"airtel",
		);
		expect(reader.listPaymentAttemptsForIntent).toHaveBeenCalledTimes(1);
	});
});

describe("clock provider isolation", () => {
	const clock = { testClock: true };
	const quote = { currency: "KES", alternateCurrencies: [], ...clock };
	const selection = select("stablecoin", "base", "ckes-base", null);
	test("clock selection, routes and callbacks do not fall back to active or retired adapters", () => {
		const registry = new ProviderRegistry()
			.register(base)
			.register(mpesa)
			.registerRetired(
				adapter(
					"old",
					[network("mpesa", "PUSH_PROMPT", [asset("KES")])],
					[callback("/old")],
				),
			);
		const router = registry.router();
		expect(router.options(quote)).toEqual([]);
		expect(() => router.route(selection, quote)).toThrow(
			expect.objectContaining({ errorCode: "PAYMENT_METHOD_INACTIVE" }),
		);
		expect(router.byNetwork("base", clock)).toBeNull();
		for (const path of ["/mpesa/callback", "/old"]) {
			expect(router.byInboundPath("POST", path, clock)).toBeNull();
			expect(router.byInboundPath("POST", path)).not.toBeNull();
		}
		expect(
			router.route(selection, { currency: "KES", testClock: false }).adapter,
		).toBe(base);
	});
	test("the same chain and registration have separate accounts, methods and limits on a clock", () => {
		const simulated = adapter(base.id, [
			{
				...network("base", "PAYER_TRANSFER", [
					asset("KES", { id: "ckes-base", step: 100n, min: 100n }),
				]),
				accounts: ["simulation"],
			},
		]);
		const registry = new ProviderRegistry()
			.register(base)
			.registerTwin(simulated);
		const router = registry.router();
		expect(registry.adapter(base.id, "clock_1")).toBe(simulated);
		expect(registry.networkAccount(base.id, "base", "clock_1")).toBe(
			"simulation",
		);
		expect(router.byNetwork("base", clock)?.adapter).toBe(simulated);
		expect(router.options(quote)).toHaveLength(1);
		const chosen = router.route(selection, quote);
		expect(chosen.adapter).toBe(simulated);
		expect(chosen.simulated).toBe(true);
		expect(chosen.network.accounts).toEqual(["simulation"]);
		expect(chosen.asset.step).toBe(100n);
		expect(router.amountRulesForProvider(base.id, "KES", clock)?.step).toBe(
			100,
		);
		expect(router.amountRulesForProvider(base.id, "KES")?.step).toBe(1);
		expect(router.options({ ...quote, testClock: false })).toHaveLength(2);
		expect(router.byStream(base.id, "base")).toBe(base);
		expect(router.byNetwork("base")?.adapter).toBe(base);
		expect(registry.adapter(base.id)).toBe(base);
		expect(
			router.route(selection, { ...quote, testClock: false }).simulated,
		).toBe(false);
	});
});

test("a clock's payment limits do not change the merchant's payable amounts", () => {
	const twin = adapter("mpesa-co", [
		network("mpesa", "PUSH_PROMPT", [asset("KES", { step: 1n, min: 1n })]),
	]);
	const router = new ProviderRegistry()
		.register(mpesa)
		.registerTwin(twin)
		.router();
	expect(router.amountRules("KES")).toEqual({ step: 100 });
	expect(router.amountRules("KES", { testClock: true })).toEqual({ step: 1 });
	expect(router.amountRulesForProvider(mpesa.id, "KES")?.step).toBe(100);
	expect(
		router.amountRulesForProvider(mpesa.id, "KES", { testClock: true })?.step,
	).toBe(1);
});
test("two clock providers cannot silently compete for one network", () => {
	const registry = new ProviderRegistry().registerTwin(mpesa);
	const duplicate = adapter("another", mpesa.describe().networks);
	expect(() => registry.registerTwin(duplicate)).toThrow(
		expect.objectContaining({ code: "NETWORK_ID_DUPLICATE" }),
	);
});
