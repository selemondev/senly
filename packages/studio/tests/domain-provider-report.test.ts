import { daraja } from "@senly/provider/daraja";
import { paystack } from "@senly/provider/paystack";
import { expect, it } from "vitest";

import {
	phoneNetworks,
	providersReportSchema,
} from "../src/lanes/domain/contract";
import {
	readProviderReport,
	type DomainPaymentRegistry,
} from "../src/lanes/domain/read";
import { MPESA_REGISTRY } from "./support/payment-registry";

const activation = {
	mode: "test",
	storedMode: null,
	currencies: ["KES"],
	providers: [
		{ key: "shop", ids: ["card", "mobile_money"] },
		{ key: "local", ids: ["mpesa"] },
	].map(({ key, ids }) => ({
		key,
		name: key,
		adapterId: key,
		status: "active" as const,
		packages: [],
		networks: ids.map((id) => ({
			id,
			name: id,
			slug: id,
			mode: "test" as const,
			assets: ["KES"],
			state: "active" as const,
			ports: ["collect"] as const,
			reasons: [],
			warnings: [],
		})),
	})),
} satisfies NonNullable<DomainPaymentRegistry["activation"]>;

const providers = { shop: paystack(), local: daraja() };

it("keeps the registered callback URLs per provider across the Studio boundary", () => {
	const callbacks = [
		{
			name: "webhook",
			method: "POST",
			url: "https://tunnel.example.test/billing/shop/hook",
		},
		{
			name: "return",
			method: "GET",
			url: "http://localhost:3000/billing/shop/return",
		},
	] as const;
	const report = readProviderReport({
		paymentRegistry: {
			...MPESA_REGISTRY,
			activation: {
				...activation,
				providers: [
					{ ...activation.providers[0]!, callbacks },
					activation.providers[1]!,
				],
			},
		},
	});
	expect(
		providersReportSchema
			.parse(report)
			.providers.map((provider) => provider.callbacks),
	).toEqual([callbacks, undefined]);
});

it("keeps only manual callback addresses in a mixed registration", () => {
	const manual = {
		name: "webhook",
		method: "POST",
		url: "https://example.test/shop/webhook",
	} as const;
	const automatic = {
		name: "confirmation",
		method: "POST",
		automatic: true,
	} as const;
	const callbacks = [
		manual,
		{ ...automatic, url: "https://example.test/shop/confirmation" },
	] as const;
	const report = readProviderReport({
		paymentRegistry: {
			...MPESA_REGISTRY,
			activation: {
				...activation,
				providers: [{ ...activation.providers[0]!, callbacks }],
			},
		},
	});
	expect(report.providers[0]?.callbacks).toEqual([manual, automatic]);
	expect(providersReportSchema.parse(report).providers[0]?.callbacks).toEqual([
		manual,
		automatic,
	]);
});

it("omits private callback data without hiding the other routes", () => {
	const route = {
		name: "webhook",
		method: "POST",
		url: "https://example.test/shop/hook",
	} as const;
	const callbacks = [
		{ ...route, secret: "private" },
		{ ...route, url: "https://user:private@example.test/hook" },
		{ ...route, url: "https://example.test/hook?t=private" },
		{ ...route, url: "https://example.test/hook#private" },
	] as const;
	const report = readProviderReport({
		paymentRegistry: {
			...MPESA_REGISTRY,
			activation: {
				...activation,
				providers: [{ ...activation.providers[0]!, callbacks }],
			},
		},
	});
	expect(report.providers[0]?.callbacks).toEqual([route]);
});

it("keeps collection currencies separate from payout limits and test clock payouts", () => {
	const ctx = {
		paymentRegistry: {
			...MPESA_REGISTRY,
			activation,
			customerPayout: (scope: { testClock: boolean }) =>
				scope.testClock
					? {
							provider: "local",
							currency: "KES",
							step: 100,
							min: 100,
							max: 25000000,
						}
					: null,
		},
		options: {
			testClocks: true,
			payouts: {
				maxAmount: [
					{ currency: "USD" as const, amount: 100 },
					{ currency: "KES" as const, amount: 20000 },
				],
				dailyLimit: [{ currency: "KES" as const, amount: 15000 }],
			},
		},
	};
	expect(readProviderReport(ctx).payouts).toEqual({
		regular: [],
		testClock: [
			{
				provider: "local",
				currency: "KES",
				step: 100,
				min: 100,
				max: 15000,
			},
		],
	});
	expect(
		readProviderReport({ paymentRegistry: { ...MPESA_REGISTRY, activation } })
			.payouts,
	).toEqual({ regular: [], testClock: [] });
});
it("only offers direct mobile prompts for saving a customer's phone", () => {
	const report = providersReportSchema.parse(
		readProviderReport({
			paymentRegistry: { ...MPESA_REGISTRY, activation },
			options: { providers },
		}),
	);
	expect(
		report.providers.flatMap((provider) =>
			provider.networks.map((network) => [
				provider.adapterId,
				network.slug,
				network.canSavePhone,
			]),
		),
	).toEqual([
		["shop", "card", false],
		["shop", "mobile_money", false],
		["local", "mpesa", true],
	]);
});

it("does not offer an inactive, non-collecting or unrecognised network", () => {
	const local = activation.providers[1]!;
	const network = local.networks[0]!;
	const report = readProviderReport({
		options: { providers },
		paymentRegistry: {
			...MPESA_REGISTRY,
			activation: {
				...activation,
				providers: [
					{ ...local, status: "inactive" },
					{
						...local,
						networks: [
							{ ...network, state: "invalid" },
							{ ...network, ports: ["refund"] },
							{ ...network, id: "unknown" },
						],
					},
				],
			},
		},
	});
	expect(
		report.providers.flatMap((provider) =>
			provider.networks.map((item) => item.canSavePhone),
		),
	).toEqual([false, false, false, false]);
});

it("distinguishes registrations offering the same network", () => {
	const local = activation.providers[1]!;
	const report = readProviderReport({
		options: { providers: { ...providers, second: daraja() } },
		paymentRegistry: {
			...MPESA_REGISTRY,
			activation: {
				...activation,
				providers: [local, { ...local, key: "second", adapterId: "second" }],
			},
		},
	});
	expect(phoneNetworks(report).map((network) => network.name)).toEqual([
		"mpesa (local)",
		"mpesa (second)",
	]);
});

it("keeps the regular balance available when the creation limit prevents payouts", () => {
	const paymentRegistry = {
		...MPESA_REGISTRY,
		activation,
		accountBalanceApps: () => ({
			provider: "local",
			payout: "remittance",
			collect: null,
		}),
		customerPayout: ({ testClock }: { testClock: boolean }) =>
			testClock
				? null
				: {
						provider: "local",
						currency: "KES",
						min: 100,
						max: 2000,
						step: 100,
					},
	};
	const report = readProviderReport({
		paymentRegistry,
		options: { payouts: { maxAmount: [{ currency: "KES", amount: 50 }] } },
	});
	expect(report.payouts?.regular).toEqual([]);
	expect(report.balanceProvider).toBe("local");
	expect(
		readProviderReport({ paymentRegistry: MPESA_REGISTRY }).balanceProvider,
	).toBeNull();
});
it("only returns documented setup details for activation reasons and warnings", () => {
	const local = activation.providers[1]!;
	const network = local.networks[0]!;
	const detail = {
		type: "missing_variable" as const,
		variable: "PROVIDER_KEY",
		value: "private-test-value",
	};
	const report = readProviderReport({
		paymentRegistry: {
			...MPESA_REGISTRY,
			activation: {
				...activation,
				providers: [
					{
						...local,
						networks: [{ ...network, reasons: [detail], warnings: [detail] }],
					},
				],
			},
		},
	});
	expect(JSON.stringify(report)).not.toContain("private-test-value");
	expect(report.providers[0]?.networks[0]?.reasons).toEqual([
		{ kind: "missing_variable", variable: "PROVIDER_KEY" },
	]);
});

it("offers only currencies with one payout route and enforces their own limits", () => {
	const report = providersReportSchema.parse(
		readProviderReport({
			paymentRegistry: {
				...MPESA_REGISTRY,
				activation,
				configured: {
					sources: [],
					methods: {},
					callbacks: [],
					refundSources: [],
					refundSteps: {},
					balanceSources: ["north", "west"].map((registration) => ({
						registration,
						providerId: "desk",
						account: "private",
						merchant: "merchant",
						mode: "test" as const,
						testClock: null,
					})),
					payoutSources: [
						{
							registration: "north",
							currencies: ["USD", "EUR", "JPY"],
							rules: {
								USD: { min: 2, step: 5, max: 5000 },
								JPY: { min: 10, step: 10, max: 10000 },
							},
						},
						{ registration: "west", currencies: ["EUR"] },
					],
				},
			},
			options: {
				payouts: {
					maxAmount: [
						{ currency: "USD", amount: 34 },
						{ currency: "JPY", amount: 987 },
					],
				},
			},
		}),
	);
	expect(report.balanceApps).toEqual([
		{ provider: "north", app: "north" },
		{ provider: "west", app: "west" },
	]);
	expect(report.balanceProvider).toBeNull();
	expect(report.payouts?.regular).toEqual([
		{ provider: "north", currency: "USD", min: 5, max: 30, step: 5 },
		{ provider: "north", currency: "JPY", min: 10, max: 980, step: 10 },
	]);
});

it("shows only enabled channels and the public callback delivery mode", () => {
	const route = {
		name: "new-order",
		method: "POST",
		url: "https://shop.example.test/hook",
	} as const;
	const report = readProviderReport({
		paymentRegistry: {
			...MPESA_REGISTRY,
			activation: {
				...activation,
				providers: [{ ...activation.providers[0]!, callbacks: [route] }],
			},
			configured: {
				sources: [],
				methods: {
					shop: {
						send: {
							network: "card",
							flow: "PUSH_PROMPT",
							type: "phone",
							name: "Ring Pay",
							currencies: ["USD"],
						},
					},
				},
				payoutSources: [],
				refundSources: [],
				refundSteps: {},
				balanceSources: [],
				callbacks: [
					{
						...route,
						registration: "shop",
						type: "event",
						relay: {
							delivery: "queue",
							allowedIps: ["127.0.0.1"],
							responseBody: "private",
						},
					},
				],
			},
		},
		options: { providers },
	});
	expect(phoneNetworks(report).map((n) => n.id)).toEqual(["card"]);
	expect(report.providers[0]?.networks[0]?.channels).toEqual(["Ring Pay"]);
	expect(report.providers[0]?.callbacks).toEqual([
		{ ...route, delivery: "queue" },
	]);
});

it("offers a simulator only to test clock customers", () => {
	const local = activation.providers[1]!;
	const report = readProviderReport({
		options: { providers, testClocks: true },
		paymentRegistry: {
			...MPESA_REGISTRY,
			activation: {
				...activation,
				providers: [{ ...local, status: "inactive", testClockOnly: true }],
			},
		},
	});
	expect(phoneNetworks(report)).toEqual([]);
	expect(phoneNetworks(report, true).map((n) => n.provider)).toEqual(["local"]);
	expect(report.providers[0]?.testClockOnly).toBe(true);
	expect(report.providers[0]?.networks[0]?.testClockPorts).toEqual(
		expect.arrayContaining(["collect", "refund", "payout"]),
	);
});
