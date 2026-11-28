import {
	type CheckoutClient,
	type CheckoutPaymentOption,
	type CheckoutTransport,
	createCheckoutClient,
	fill,
	HANDHELD_MEDIA_QUERY,
	STABLECOIN_CHECKOUT_DEFAULTS as C,
	type StablecoinFamilyClient,
	type StablecoinNetworkOption,
	WalletConnectorError,
} from "@senly/billing-core";
import {
	SIMULATED_INJECTED_WALLET,
	SIMULATED_NETWORKS,
	SIMULATED_RECIPIENT,
	type SimulatedConnector,
	type SimulatedTransport,
	simulatedConnector,
	simulatedFamilyClient,
	simulatedTransport,
	simulatedWalletConnect,
} from "@senly/billing-core/test-support";
import {
	Checkout as ReactCheckout,
	type CheckoutProps as ReactCheckoutProps,
} from "@senly/react";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, h } from "vue";

import { Checkout, type CheckoutProps } from "../../src/components/checkout";
import { domTree } from "./dom";

type SharedProps = ReactCheckoutProps & CheckoutProps;

type Setup = {
	transport: SimulatedTransport;
	wire?: CheckoutTransport;
	connector?: SimulatedConnector;
	wallets?: readonly StablecoinFamilyClient[];
};

type Scenario = {
	name: string;
	step: string;
	handheld?: boolean;
	settleMs?: number;
	setup: () => Setup;
	run: (host: HTMLElement, setup: Setup) => Promise<void>;
};

const BASE = SIMULATED_NETWORKS[0]!;
const POLYGON = SIMULATED_NETWORKS[2]!;
const SOLANA: StablecoinNetworkOption = {
	...BASE,
	id: "solana",
	name: "Solana",
	feeAsset: "SOL",
};
const PAYMENT_URI = `ethereum:${BASE.assets[0]!.assetId}@8453/transfer?address=${SIMULATED_RECIPIENT}&uint256=10354213`;
const TX_ID = `0x${"1".padStart(64, "0")}`;
const START = new Date("2026-11-18T12:00:00.000Z");
const ID_BASE = /_r_[0-9a-z]+_|«r[0-9a-z]+»|\bv-\d+/g;
const originalMatchMedia = window.matchMedia;

const cleanups: Array<() => void> = [];

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	for (const run of cleanups.splice(0)) run();
	window.matchMedia = originalMatchMedia;
	vi.useRealTimers();
	document.body.innerHTML = "";
});

async function flush(ms = 0) {
	await act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});
}

function control(host: HTMLElement, name: string) {
	const match = [...host.querySelectorAll<HTMLElement>("button, a")].find(
		(element) =>
			(
				element.getAttribute("aria-label") ??
				element.textContent ??
				""
			).trim() === name,
	);
	if (!match) throw new Error(`no control named "${name}"`);
	return match;
}

async function press(host: HTMLElement, name: string, ms = 0) {
	const target = control(host, name);
	if (target instanceof HTMLAnchorElement)
		target.addEventListener("click", (event) => event.preventDefault());
	act(() => target.click());
	await flush(ms);
}

function useHandheld() {
	// SAFETY: Checkout reads only `matches` from the returned media query list.
	window.matchMedia = ((query: string) => ({
		matches: query === HANDHELD_MEDIA_QUERY,
		media: query,
		onchange: null,
		addEventListener: () => undefined,
		removeEventListener: () => undefined,
		addListener: () => undefined,
		removeListener: () => undefined,
		dispatchEvent: () => false,
	})) as typeof window.matchMedia;
}

function props(client: CheckoutClient, setup: Setup): SharedProps {
	return {
		merchant: { name: "Senly Hono" },
		product: { name: "Pro" },
		price: "USD 10.35",
		total: "USD 10.35",
		defaultEmail: "ada@example.com",
		defaultFirstName: "Ada",
		defaultLastName: "Lovelace",
		defaultPhoneNumber: "0712 345 678",
		client,
		wallets: setup.wallets,
	};
}

function snapshot(host: HTMLElement): string {
	for (const ghost of host.querySelectorAll(
		".senly-checkout__stablecoin-body--leaving",
	))
		ghost.remove();
	const ids = new Map<string, string>();
	return JSON.stringify(domTree(host), null, 1).replace(ID_BASE, (match) => {
		const known = ids.get(match);
		if (known) return known;
		const next = `ID${ids.size + 1}`;
		ids.set(match, next);
		return next;
	});
}

async function render(
	framework: "react" | "vue",
	scenario: Scenario,
): Promise<{ tree: string; step: string | null }> {
	vi.setSystemTime(START);
	if (scenario.handheld) useHandheld();
	const setup = scenario.setup();
	const client = createCheckoutClient({
		transport: setup.wire ?? setup.transport,
	});
	const shared = props(client, setup);
	const host = document.createElement("div");
	document.body.append(host);
	if (framework === "react") {
		const root = createRoot(host);
		act(() => root.render(createElement(ReactCheckout, shared)));
		cleanups.push(() => act(() => root.unmount()));
	} else {
		const app = createApp({ render: () => h(Checkout, shared) });
		app.mount(host);
		cleanups.push(() => app.unmount());
	}
	cleanups.push(() => client.destroy());
	await flush();
	await scenario.run(host, setup);
	await flush(scenario.settleMs ?? 400);
	const panel = host.querySelector(".senly-checkout__stablecoin");
	const tree = snapshot(host);
	const step = host.querySelector(".senly-checkout__success:not([data-hidden])")
		? "receipt"
		: (panel?.getAttribute("data-step") ?? null);
	for (const run of cleanups.splice(0)) run();
	document.body.innerHTML = "";
	window.matchMedia = originalMatchMedia;
	return { tree, step };
}

function wallet(options: Parameters<typeof simulatedConnector>[0] = {}) {
	return () => {
		const connector = simulatedConnector({
			wallets: [SIMULATED_INJECTED_WALLET],
			...options,
		});
		return {
			transport: simulatedTransport(),
			connector,
			wallets: [simulatedFamilyClient(connector)],
		};
	};
}

async function toWalletList(host: HTMLElement) {
	await press(host, C.continueLabel, 300);
	await press(host, C.connectWalletLabel, 500);
}

async function toReview(host: HTMLElement) {
	await toWalletList(host);
	await press(host, fill(C.installedWalletName, { wallet: "MetaMask" }), 300);
}

async function toInstructions(host: HTMLElement) {
	await press(host, C.continueLabel, 300);
}

function manual(networks = [POLYGON]) {
	return () => ({ transport: simulatedTransport({ networks }) });
}

const scenarios: Scenario[] = [
	{
		name: "choosing the token and network",
		step: "choosing_asset",
		setup: () => ({
			transport: simulatedTransport({ networks: [SOLANA, BASE] }),
		}),
		run: async (host) => {
			const gradients = [...host.querySelectorAll("linearGradient")];
			expect(gradients.length).toBeGreaterThan(0);
			for (const gradient of gradients) {
				expect(gradient.id).toMatch(/.-solana-mark$/);
				expect(
					host.querySelector(`path[fill="url(#${gradient.id})"]`),
				).not.toBeNull();
			}
		},
	},
	{
		name: "choosing between a wallet and sending",
		step: "choosing_method",
		setup: wallet(),
		run: (host) => press(host, C.continueLabel, 300),
	},
	{
		name: "looking for wallets",
		step: "discovering",
		settleMs: 250,
		setup: wallet({ wallets: [], announceDelayMs: 10_000 }),
		run: async (host) => {
			await press(host, C.continueLabel);
			await press(host, C.connectWalletLabel);
		},
	},
	{
		name: "the wallet list",
		step: "choosing_wallet",
		setup: wallet(),
		run: toWalletList,
	},
	{
		name: "no wallet found",
		step: "no_wallet",
		setup: wallet({ wallets: [] }),
		run: toWalletList,
	},
	{
		name: "the phone list",
		step: "phone_list",
		handheld: true,
		setup: () => {
			const connector = simulatedConnector({
				wallets: [],
				walletConnect: simulatedWalletConnect(),
			});
			return {
				transport: simulatedTransport({
					attempt: { paymentUri: PAYMENT_URI },
				}),
				connector,
				wallets: [
					simulatedFamilyClient(connector, () => [
						{
							walletId: "io.metamask",
							name: "MetaMask",
							href: "metamask://dapp/checkout.senly.dev",
						},
					]),
				],
			};
		},
		run: (host) => press(host, C.continueLabel, 400),
	},
	{
		name: "pairing a wallet through WalletConnect on a phone",
		step: "connecting",
		handheld: true,
		setup: () => {
			const walletConnect = simulatedWalletConnect({
				links: [
					{
						walletId: "io.metamask",
						name: "MetaMask",
						href: "metamask://wc?uri=pairing",
					},
				],
			});
			walletConnect.gate.hold();
			return wallet({ wallets: [], walletConnect })();
		},
		run: async (host) => {
			await press(host, C.continueLabel, 400);
			await press(host, C.anotherWalletName, 300);
			expect(
				[...host.querySelectorAll(".senly-checkout__wallet-row")].map((row) =>
					row.getAttribute("aria-label"),
				),
			).toEqual(["Open MetaMask", "Other wallet"]);
		},
	},
	{
		name: "connecting with the ring and the carried icon",
		step: "connecting",
		setup: () => {
			const setup = wallet()();
			setup.connector.gates.connect.hold();
			return setup;
		},
		run: async (host) => {
			await toReview(host);
			expect(
				host.querySelector(".senly-checkout__connecting-icon[data-carried]"),
			).not.toBeNull();
		},
	},
	{
		name: "pairing a phone wallet by QR code",
		step: "connecting",
		setup: () => {
			const walletConnect = simulatedWalletConnect();
			walletConnect.gate.hold();
			return wallet({ walletConnect })();
		},
		run: async (host) => {
			await toWalletList(host);
			await press(host, C.otherWalletsLabel, 300);
		},
	},
	{
		name: "switching the wallet's network",
		step: "switching_network",
		setup: () => {
			const setup = wallet()();
			setup.connector.gates.ensureNetwork.hold();
			return setup;
		},
		run: toReview,
	},
	{
		name: "the review with the account chip",
		step: "ready",
		setup: wallet(),
		run: toReview,
	},
	{
		name: "waiting for the wallet's approval",
		step: "awaiting_signature",
		setup: () => {
			const setup = wallet()();
			setup.connector.gates.send.hold();
			return setup;
		},
		run: async (host) => {
			await toReview(host);
			await press(host, "Pay 10.354213 USDC", 300);
		},
	},
	{
		name: "sent with a known transaction",
		step: "submitted",
		setup: wallet(),
		run: async (host) => {
			await toReview(host);
			await press(host, "Pay 10.354213 USDC", 300);
			expect(
				host.querySelector(".senly-checkout__stablecoin-title")?.textContent,
			).toBe(C.sentTitle);
		},
	},
	{
		name: "sent with an unknown outcome",
		step: "submitted",
		setup: () => {
			const setup = wallet()();
			setup.connector.gates.send.failNext(
				new WalletConnectorError("outcome_unknown"),
			);
			return setup;
		},
		run: async (host) => {
			await toReview(host);
			await press(host, "Pay 10.354213 USDC", 300);
			expect(
				host.querySelector(".senly-checkout__stablecoin-title")?.textContent,
			).toBe(C.sentUnknownTitle);
		},
	},
	{
		name: "the transfer seen on the network",
		step: "detected",
		setup: wallet(),
		run: async (host, setup) => {
			await toReview(host);
			await press(host, "Pay 10.354213 USDC", 300);
			setup.transport.update({ stage: "detected", txId: TX_ID });
			await flush(3000);
		},
	},
	{
		name: "send instructions",
		step: "showing_instructions",
		setup: manual(),
		run: toInstructions,
	},
	{
		name: "send instructions with the QR code and the transaction ID field",
		step: "showing_instructions",
		setup: manual([BASE]),
		run: async (host) => {
			await toInstructions(host);
			expect(host.querySelector('svg[role="img"]')).not.toBeNull();
			await press(host, C.transactionIdLabel);
		},
	},
	{
		name: "expired",
		step: "expired",
		setup: manual(),
		run: async (host, setup) => {
			await toInstructions(host);
			setup.transport.update({ stage: "expired" });
			await flush(3000);
		},
	},
	{
		name: "under review",
		step: "under_review",
		setup: manual(),
		run: async (host, setup) => {
			await toInstructions(host);
			setup.transport.update({ stage: "under_review" });
			await flush(3000);
		},
	},
	{
		name: "Checkout's receipt after the payment succeeds",
		step: "receipt",
		setup: wallet(),
		run: async (host, setup) => {
			await toReview(host);
			await press(host, "Pay 10.354213 USDC", 300);
			setup.transport.update({ stage: "succeeded", txId: TX_ID });
			await flush(3000);
			await flush(3000);
			expect(host.textContent).toContain("USDC on Base");
		},
	},
];

function mobileMoneyOptions(): readonly CheckoutPaymentOption[] {
	return [
		{
			type: "mobile_money",
			currency: "KES",
			networks: [{ id: "mpesa", name: "M-Pesa", payWithReference: false }],
		},
		{ type: "stablecoin", currency: "USD", networks: SIMULATED_NETWORKS },
	];
}

function inKes(transport: SimulatedTransport): Setup {
	return {
		transport,
		wire: {
			paymentOptions: (signal) =>
				transport
					.paymentOptions(signal)
					.then((result) => ({ ...result, currency: "KES" })),
			switchCurrency: (next, signal) => transport.switchCurrency(next, signal),
			pay: (input, signal) => transport.pay(input, signal),
			attempt: (signal) => transport.attempt(signal),
			reportTransaction: (input, signal) =>
				transport.reportTransaction(input, signal),
		},
	};
}

const methodScenarios: Scenario[] = [
	{
		name: "no payment options",
		step: "",
		setup: () => ({ transport: simulatedTransport({ options: [] }) }),
		run: async () => undefined,
	},
	{
		name: "a refused currency switch",
		step: "",
		setup: () => {
			const transport = simulatedTransport({ options: mobileMoneyOptions() });
			transport.gates.switchCurrency.failNext(new Error("refused"));
			return inKes(transport);
		},
		run: async (host) => {
			const radio = [
				...host.querySelectorAll<HTMLInputElement>(
					".senly-checkout__method-radio",
				),
			].find((input) => input.value === "stablecoin");
			act(() => radio?.click());
			await flush();
		},
	},
];

describe("stablecoin Checkout DOM parity with @senly/react", () => {
	it.each(scenarios.map((scenario) => [scenario.name, scenario] as const))(
		"%s",
		async (_, scenario) => {
			const react = await render("react", scenario);
			expect(react.step).toBe(scenario.step);
			const vue = await render("vue", scenario);
			expect(vue.step).toBe(scenario.step);
			expect(vue.tree).toEqual(react.tree);
		},
	);

	it.each(
		methodScenarios.map((scenario) => [scenario.name, scenario] as const),
	)("%s", async (_, scenario) => {
		const react = await render("react", scenario);
		const vue = await render("vue", scenario);
		expect(vue.tree).toEqual(react.tree);
	});
});
