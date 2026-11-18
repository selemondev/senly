import {
	type CheckoutClient,
	type CheckoutTransport,
	createCheckoutClient,
	fill,
	HANDHELD_MEDIA_QUERY,
	STABLECOIN_CHECKOUT_DEFAULTS as C,
	type StablecoinAttemptStage,
	type StablecoinFamilyClient,
	WalletConnectorError,
} from "@senly/billing-core";
import {
	SIMULATED_INJECTED_WALLET,
	SIMULATED_RECIPIENT,
	type SimulatedConnector,
	type SimulatedTransport,
	type SimulatedWalletConnect,
	simulatedConnector,
	simulatedFamilyClient,
	simulatedTransport,
	simulatedWalletConnect,
} from "@senly/billing-core/test-support";
import {
	Checkout as ReactCheckout,
	type CheckoutProps as ReactCheckoutProps,
} from "@senly/react";
import { render } from "@testing-library/svelte";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { flushSync, tick } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Checkout from "../../src/components/checkout/Checkout.svelte";
import type { CheckoutProps } from "../../src/components/checkout/types.js";
import { serialise } from "./parity.js";
import {
	BASE,
	control,
	inCurrency,
	POLYGON,
	TWO_CURRENCIES,
} from "./stablecoin-support.js";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const PAYMENT_URI = `ethereum:${BASE.assets[0]!.assetId}@8453/transfer?address=${SIMULATED_RECIPIENT}&uint256=10354213`;
const START = new Date("2026-11-18T12:00:00.000Z");
const METAMASK = fill(C.installedWalletName, { wallet: "MetaMask" });
const originalMatchMedia = window.matchMedia;

type Sim = {
	transport: SimulatedTransport;
	connector: SimulatedConnector | null;
	walletConnect: SimulatedWalletConnect | null;
};

type Setup = {
	sim: Sim;
	clientTransport: CheckoutTransport;
	wallets: readonly StablecoinFamilyClient[];
};

type Driver = {
	host: HTMLElement;
	press(name: string): Promise<void>;
	flush(ms?: number): Promise<void>;
	unmount(): void;
};

type Scenario = {
	name: string;
	step: string | null;
	handheld?: boolean;
	settle?: number;
	setup: () => Setup;
	walk: (driver: Driver, sim: Sim) => Promise<void>;
};

const BASE_PROPS = {
	merchant: { name: "Senly Hono" },
	product: { name: "Pro" },
	price: "USD 10.35",
	total: "USD 10.35",
	defaultEmail: "ada@example.com",
	defaultFirstName: "Ada",
	defaultLastName: "Lovelace",
};

async function mountReact(
	client: CheckoutClient,
	wallets: readonly StablecoinFamilyClient[],
) {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	const props: ReactCheckoutProps = { ...BASE_PROPS, client, wallets };
	act(() => root.render(createElement(ReactCheckout, props)));
	const flush = async (ms = 0) => {
		await act(async () => {
			await vi.advanceTimersByTimeAsync(ms);
		});
	};
	const driver: Driver = {
		host,
		flush,
		press: async (name) => {
			act(() => control(host, name).click());
			await flush();
		},
		unmount: () => act(() => root.unmount()),
	};
	await flush();
	return driver;
}

async function mountSvelte(
	client: CheckoutClient,
	wallets: readonly StablecoinFamilyClient[],
) {
	const host = document.createElement("div");
	document.body.append(host);
	const props: CheckoutProps = { ...BASE_PROPS, client, wallets };
	const rendered = render(Checkout, { props, target: host });
	const flush = async (ms = 0) => {
		await vi.advanceTimersByTimeAsync(ms);
		flushSync();
		await tick();
	};
	const driver: Driver = {
		host,
		flush,
		press: async (name) => {
			control(host, name).click();
			await flush();
		},
		unmount: () => rendered.unmount(),
	};
	await flush();
	return driver;
}

function canonicalIds(root: Element) {
	const tokens = new Map<string, string>();
	const token = (value: string) => {
		let known = tokens.get(value);
		if (!known) {
			known = `id${tokens.size}`;
			tokens.set(value, known);
		}
		return known;
	};
	for (const element of [root, ...root.querySelectorAll("*")]) {
		const slot = element.getAttribute("data-slot") ?? "";
		if (element.parentElement?.closest('[data-slot^="select"]')) continue;
		if (slot.startsWith("select") && slot !== "select-trigger") continue;
		const names =
			slot === "select-trigger"
				? ["id", "aria-labelledby"]
				: [
						"id",
						"for",
						"name",
						"aria-labelledby",
						"aria-describedby",
						"aria-controls",
					];
		for (const name of names) {
			const value = element.getAttribute(name);
			if (value && !value.endsWith("-hidden-input"))
				element.setAttribute(name, value.split(" ").map(token).join(" "));
		}
		const fillValue = element.getAttribute("fill");
		const reference = fillValue?.match(/^url\(#(.+)\)$/);
		if (reference)
			element.setAttribute("fill", `url(#${token(reference[1]!)})`);
	}
}

function handheldMedia(query: string) {
	return {
		matches: query === HANDHELD_MEDIA_QUERY,
		media: query,
		onchange: null,
		addEventListener: () => undefined,
		removeEventListener: () => undefined,
		addListener: () => undefined,
		removeListener: () => undefined,
		dispatchEvent: () => false,
	};
}

async function renderScenario(
	scenario: Scenario,
	mount: (
		client: CheckoutClient,
		wallets: readonly StablecoinFamilyClient[],
	) => Promise<Driver>,
) {
	vi.setSystemTime(START);
	// SAFETY: Checkout reads only `matches` from the returned media query list.
	window.matchMedia = (
		scenario.handheld ? handheldMedia : originalMatchMedia
	) as typeof window.matchMedia;
	const { sim, clientTransport, wallets } = scenario.setup();
	const client = createCheckoutClient({ transport: clientTransport });
	const driver = await mount(client, wallets);
	await scenario.walk(driver, sim);
	await driver.flush(scenario.settle ?? 400);
	const step =
		driver.host
			.querySelector(".senly-checkout__stablecoin")
			?.getAttribute("data-step") ?? null;
	canonicalIds(driver.host);
	const tree = serialise(driver.host);
	driver.unmount();
	client.destroy();
	driver.host.remove();
	return { step, tree };
}

function plain(): Setup {
	const transport = simulatedTransport();
	return {
		sim: { transport, connector: null, walletConnect: null },
		clientTransport: transport,
		wallets: [],
	};
}

function manual(): Setup {
	const transport = simulatedTransport({
		networks: [POLYGON],
		attempt: { paymentUri: PAYMENT_URI },
	});
	return {
		sim: { transport, connector: null, walletConnect: null },
		clientTransport: transport,
		wallets: [],
	};
}

function withWallet(
	options: Parameters<typeof simulatedConnector>[0] = {},
	walletConnect: SimulatedWalletConnect | null = null,
	deepLinks?: Parameters<typeof simulatedFamilyClient>[1],
): Setup {
	const transport = simulatedTransport({
		attempt: { paymentUri: PAYMENT_URI },
	});
	const connector = simulatedConnector({
		wallets: [SIMULATED_INJECTED_WALLET],
		...options,
		walletConnect,
	});
	return {
		sim: { transport, connector, walletConnect },
		clientTransport: transport,
		wallets: [simulatedFamilyClient(connector, deepLinks)],
	};
}

async function toReview(driver: Driver) {
	await driver.press(C.continueLabel);
	await driver.press(C.connectWalletLabel);
	await driver.flush(500);
	await driver.press(METAMASK);
	await driver.flush();
}

async function toInstructions(driver: Driver) {
	await driver.press(C.continueLabel);
}

function serverStage(stage: StablecoinAttemptStage) {
	return async (driver: Driver, sim: Sim) => {
		await toInstructions(driver);
		sim.transport.update({ stage });
		await driver.flush(3000);
		await driver.flush(3000);
	};
}

const SCENARIOS: Scenario[] = [
	{
		name: "method rows from a two-currency client",
		step: null,
		setup: () => {
			const transport = simulatedTransport({ options: TWO_CURRENCIES });
			return {
				sim: { transport, connector: null, walletConnect: null },
				clientTransport: inCurrency(transport, "KES"),
				wallets: [],
			};
		},
		walk: async () => undefined,
	},
	{
		name: "choosing the token and network",
		step: "choosing_asset",
		setup: plain,
		walk: async () => undefined,
	},
	{
		name: "choosing how to pay",
		step: "choosing_method",
		setup: () => withWallet(),
		walk: async (driver) => driver.press(C.continueLabel),
	},
	{
		name: "discovering wallets",
		step: "discovering",
		setup: () => withWallet({ announceDelayMs: 60_000 }),
		settle: 300,
		walk: async (driver) => {
			await driver.press(C.continueLabel);
			await driver.press(C.connectWalletLabel);
		},
	},
	{
		name: "choosing a wallet",
		step: "choosing_wallet",
		setup: () => withWallet(),
		walk: async (driver) => {
			await driver.press(C.continueLabel);
			await driver.press(C.connectWalletLabel);
			await driver.flush(500);
		},
	},
	{
		name: "no wallet found",
		step: "no_wallet",
		setup: () => withWallet({ wallets: [] }),
		walk: async (driver) => {
			await driver.press(C.continueLabel);
			await driver.press(C.connectWalletLabel);
			await driver.flush(500);
		},
	},
	{
		name: "the phone list",
		step: "phone_list",
		handheld: true,
		setup: () =>
			withWallet({ wallets: [] }, simulatedWalletConnect(), () => [
				{
					walletId: "io.metamask",
					name: "MetaMask",
					href: "metamask://dapp/checkout.senly.dev",
				},
			]),
		walk: async (driver) => {
			await driver.press(C.continueLabel);
			await driver.flush(400);
		},
	},
	{
		name: "connecting with the carried wallet icon",
		step: "connecting",
		setup: () => {
			const setup = withWallet();
			setup.sim.connector!.gates.connect.hold();
			return setup;
		},
		walk: async (driver) => {
			await driver.press(C.continueLabel);
			await driver.press(C.connectWalletLabel);
			await driver.flush(500);
			await driver.press(METAMASK);
		},
	},
	{
		name: "pairing a phone wallet by QR code",
		step: "connecting",
		setup: () => {
			const walletConnect = simulatedWalletConnect();
			walletConnect.gate.hold();
			return withWallet({ wallets: [] }, walletConnect);
		},
		walk: async (driver) => {
			await driver.press(C.continueLabel);
			await driver.press(C.connectWalletLabel);
			await driver.flush(500);
			await driver.press(C.otherWalletsLabel);
		},
	},
	{
		name: "switching the network",
		step: "switching_network",
		setup: () => {
			const setup = withWallet();
			setup.sim.connector!.gates.ensureNetwork.hold();
			return setup;
		},
		walk: toReview,
	},
	{
		name: "reviewing the payment",
		step: "ready",
		setup: () => withWallet(),
		walk: toReview,
	},
	{
		name: "awaiting the wallet signature",
		step: "awaiting_signature",
		setup: () => {
			const setup = withWallet();
			setup.sim.connector!.gates.send.hold();
			return setup;
		},
		walk: async (driver) => {
			await toReview(driver);
			await driver.press("Pay 10.354213 USDC");
		},
	},
	{
		name: "a sent transfer with a known transaction",
		step: "submitted",
		setup: () => withWallet(),
		walk: async (driver) => {
			await toReview(driver);
			await driver.press("Pay 10.354213 USDC");
			await driver.flush();
		},
	},
	{
		name: "a sent transfer with an unknown outcome",
		step: "submitted",
		setup: () => {
			const setup = withWallet();
			setup.sim.connector!.gates.send.failNext(
				new WalletConnectorError("outcome_unknown"),
			);
			return setup;
		},
		walk: async (driver) => {
			await toReview(driver);
			await driver.press("Pay 10.354213 USDC");
			await driver.flush(300);
		},
	},
	{
		name: "a detected transfer",
		step: "detected",
		setup: () => withWallet(),
		walk: async (driver, sim) => {
			await toReview(driver);
			await driver.press("Pay 10.354213 USDC");
			await driver.flush();
			sim.transport.update({
				stage: "detected",
				txId: `0x${"1".padStart(64, "0")}`,
			});
			await driver.flush(3000);
		},
	},
	{
		name: "a confirming transfer",
		step: "confirming",
		setup: () => withWallet(),
		walk: async (driver, sim) => {
			await toReview(driver);
			await driver.press("Pay 10.354213 USDC");
			await driver.flush();
			sim.transport.update({
				stage: "confirming",
				txId: `0x${"1".padStart(64, "0")}`,
			});
			await driver.flush(3000);
		},
	},
	{
		name: "the send instructions with a QR code",
		step: "showing_instructions",
		setup: manual,
		walk: toInstructions,
	},
	{
		name: "the send instructions with the transaction ID field open",
		step: "showing_instructions",
		setup: manual,
		walk: async (driver) => {
			await toInstructions(driver);
			await driver.press(C.transactionIdLabel);
		},
	},
	{
		name: "an expired attempt",
		step: "expired",
		setup: manual,
		walk: serverStage("expired"),
	},
	{
		name: "an attempt under review",
		step: "under_review",
		setup: manual,
		walk: serverStage("under_review"),
	},
	{
		name: "a failed attempt",
		step: "failed",
		setup: manual,
		walk: serverStage("failed"),
	},
	{
		name: "Checkout's own receipt after a paid attempt",
		step: "succeeded",
		setup: () => withWallet(),
		walk: async (driver, sim) => {
			await toReview(driver);
			await driver.press("Pay 10.354213 USDC");
			await driver.flush();
			sim.transport.update({
				stage: "succeeded",
				txId: `0x${"1".padStart(64, "0")}`,
			});
			await driver.flush(3000);
			await driver.flush(3000);
		},
	},
];

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	window.matchMedia = originalMatchMedia;
	vi.useRealTimers();
	document.body.innerHTML = "";
});

describe("stablecoin Checkout parity with React", () => {
	it.each(SCENARIOS.map((scenario) => [scenario.name, scenario] as const))(
		"renders %s identically",
		async (_name, scenario) => {
			const react = await renderScenario(scenario, mountReact);
			const svelte = await renderScenario(scenario, mountSvelte);
			expect(react.step).toBe(scenario.step);
			expect(svelte.step).toBe(scenario.step);
			expect(svelte.tree).toBe(react.tree);
		},
	);

	it("shows the receipt with the tint, explorer link and transaction reference", async () => {
		const scenario = SCENARIOS.at(-1)!;
		vi.setSystemTime(START);
		const { sim, clientTransport, wallets } = scenario.setup();
		const client = createCheckoutClient({ transport: clientTransport });
		const driver = await mountSvelte(client, wallets);
		await scenario.walk(driver, sim);
		const success = driver.host.querySelector<HTMLElement>(
			".senly-checkout__success",
		)!;
		expect(success.hasAttribute("data-tinted")).toBe(true);
		expect(success.style.getPropertyValue("--senly-stablecoin-tint")).not.toBe(
			"",
		);
		expect(success.textContent).toContain("USDC on Base");
		driver.unmount();
		client.destroy();
	});
});
