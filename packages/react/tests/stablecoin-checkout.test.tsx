// @vitest-environment happy-dom
import {
	CHECKOUT_DEFAULTS,
	type CheckoutClient,
	type CheckoutPaymentOption,
	type CheckoutTransport,
	createCheckoutClient,
	createHttpCheckoutTransport,
	fill,
	HANDHELD_MEDIA_QUERY,
	STABLECOIN_CHECKOUT_DEFAULTS as C,
	type MobileMoneyAttemptView,
	type StablecoinNetworkOption,
	type WalletInfo,
	WalletConnectorError,
} from "@senly/billing-core";
import NumberFlowLite from "@senly/billing-core/number-flow";
import {
	SIMULATED_ACCOUNT,
	SIMULATED_INJECTED_WALLET,
	SIMULATED_NETWORKS,
	SIMULATED_RECIPIENT,
	SIMULATED_SERVER_TIME,
	SIMULATED_TRON_NETWORK,
	type SimulatedTransport,
	simulatedConnector,
	simulatedFamilyClient,
	simulatedTransport,
	simulatedWalletConnect,
	SIMULATED_PAIRING_URI,
} from "@senly/billing-core/test-support";
import { tronWallets } from "@senly/billing-core/wallets/tron";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Checkout, type CheckoutProps } from "../src/components/checkout";
import { rasterize } from "./qr-raster";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const BASE = SIMULATED_NETWORKS[0]!;
const POLYGON = SIMULATED_NETWORKS[2]!;
const PAYMENT_URI = `ethereum:${BASE.assets[0]!.assetId}@8453/transfer?address=${SIMULATED_RECIPIENT}&uint256=10354213`;

const TWO_CURRENCIES: readonly CheckoutPaymentOption[] = [
	{
		type: "mobile_money",
		currency: "KES",
		networks: [{ id: "mpesa", name: "M-Pesa" }],
	},
	{ type: "stablecoin", currency: "USD", networks: SIMULATED_NETWORKS },
];

let root: Root | null = null;
let client: CheckoutClient | null = null;
const originalMatchMedia = window.matchMedia;

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	act(() => root?.unmount());
	client?.destroy();
	root = null;
	client = null;
	window.matchMedia = originalMatchMedia;
	vi.useRealTimers();
	document.body.innerHTML = "";
});

async function flush(ms = 0) {
	await act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});
}

function recordingTransport(transport: SimulatedTransport, order: string[]) {
	const recorded: CheckoutTransport = {
		paymentOptions: (signal) => transport.paymentOptions(signal),
		switchCurrency: (currency, signal) => {
			order.push(`switch:${currency}`);
			return transport.switchCurrency(currency, signal);
		},
		pay: (input, signal) => {
			order.push(
				`pay:${"type" in input.selection ? input.selection.type : "saved"}`,
			);
			return transport.pay(input, signal);
		},
		attempt: (signal) => transport.attempt(signal),
		reportTransaction: (input, signal) =>
			transport.reportTransaction(input, signal),
	};
	return recorded;
}

function inCurrency(
	transport: CheckoutTransport,
	currency: string,
): CheckoutTransport {
	return {
		paymentOptions: (signal) =>
			transport
				.paymentOptions(signal)
				.then((result) => ({ ...result, currency })),
		switchCurrency: (next, signal) => transport.switchCurrency(next, signal),
		pay: (input, signal) => transport.pay(input, signal),
		attempt: (signal) => transport.attempt(signal),
		reportTransaction: (input, signal) =>
			transport.reportTransaction(input, signal),
	};
}

async function renderCheckout(
	transport: CheckoutTransport,
	props: Partial<CheckoutProps> = {},
) {
	const host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	client = createCheckoutClient({ transport });
	const base: CheckoutProps = {
		merchant: { name: "Senly Hono" },
		product: { name: "Pro" },
		price: "USD 10.35",
		total: "USD 10.35",
		defaultEmail: "ada@example.com",
		defaultFirstName: "Ada",
		defaultLastName: "Lovelace",
		client,
	};
	act(() => root?.render(<Checkout {...base} {...props} />));
	await flush();
	return host;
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

async function press(host: HTMLElement, name: string) {
	act(() => control(host, name).click());
	await flush();
}

function methodRadio(host: HTMLElement, label: string) {
	const header = [
		...host.querySelectorAll<HTMLLabelElement>(
			".senly-checkout__method-header",
		),
	].find(
		(element) =>
			element.querySelector(".senly-checkout__method-label")?.textContent ===
			label,
	);
	const radio = header?.querySelector<HTMLInputElement>("input[type=radio]");
	if (!radio) throw new Error(`no method row "${label}"`);
	return radio;
}

function title(host: HTMLElement) {
	return host.querySelector(".senly-checkout__stablecoin-title")?.textContent;
}

function payButton(host: HTMLElement) {
	return host.querySelector<HTMLButtonElement>(".senly-checkout__pay");
}

function walletRows(host: HTMLElement) {
	return [...host.querySelectorAll<HTMLElement>(".senly-checkout__wallet-row")];
}

function rowNames(host: HTMLElement) {
	return walletRows(host).map((row) => row.getAttribute("aria-label"));
}

async function reviewWithMetaMask(host: HTMLElement) {
	await press(host, C.continueLabel);
	await press(host, C.connectWalletLabel);
	await flush(500);
	await press(host, "MetaMask, installed");
	await flush();
}

describe("Checkout method rows from a client", () => {
	it("shows a completed checkout on reload without claiming a charge or asking for payment", async () => {
		const fetch = vi.fn(async () =>
			Response.json(
				{
					error: {
						code: "CHECKOUT_SESSION_NOT_PAYABLE",
						context: { reason: "complete" },
					},
				},
				{ status: 410 },
			),
		);
		const host = await renderCheckout(
			createHttpCheckoutTransport({
				apiURL: "https://shop.test/api/billing",
				token: "cs_pub_trial",
				fetch,
			}),
		);
		expect(fetch).toHaveBeenCalledTimes(1);
		const receipt = host.querySelector(".senly-checkout__success");
		expect(receipt?.textContent).toContain("Checkout complete");
		expect(receipt?.textContent).not.toContain("Amount paid");
		expect(receipt?.textContent).not.toContain("Paid with");
		expect(host.textContent).not.toContain(
			CHECKOUT_DEFAULTS.totalsUnavailableMessage,
		);
		expect(host.querySelector("form")?.getAttribute("aria-hidden")).toBe(
			"true",
		);
	});

	it("labels each row with its currency when the options span two currencies", async () => {
		const host = await renderCheckout(
			inCurrency(simulatedTransport({ options: TWO_CURRENCIES }), "KES"),
		);
		const labels = [
			...host.querySelectorAll(".senly-checkout__method-label"),
		].map((element) => element.textContent);
		expect(labels).toEqual(["Mobile money (KES)", "Stablecoins (USD)"]);
		expect(methodRadio(host, "Mobile money (KES)").checked).toBe(true);
		expect(host.querySelector('input[autocomplete="tel"]')).not.toBeNull();
		expect(payButton(host)).not.toBeNull();
	});

	it("leaves the currency off the labels when every option shares one", async () => {
		const host = await renderCheckout(
			simulatedTransport({
				options: [
					{
						type: "mobile_money",
						currency: "USD",
						networks: [{ id: "mpesa", name: "M-Pesa" }],
					},
					{ type: "stablecoin", currency: "USD", networks: SIMULATED_NETWORKS },
				],
			}),
		);
		const labels = [
			...host.querySelectorAll(".senly-checkout__method-label"),
		].map((element) => element.textContent);
		expect(labels).toEqual(["Mobile money", "Stablecoins"]);
	});

	it("shows the unavailable message and no Pay button when the server returns no options", async () => {
		const host = await renderCheckout(simulatedTransport({ options: [] }));
		expect(host.textContent).toContain(
			CHECKOUT_DEFAULTS.paymentUnavailableMessage,
		);
		expect(payButton(host)).toBeNull();
		expect(host.querySelector(".senly-checkout__method")).toBeNull();
	});

	it("switches the currency before paying and hides the phone field and the Pay button", async () => {
		const order: string[] = [];
		const onCurrencyChange = vi.fn();
		const transport = simulatedTransport({ options: TWO_CURRENCIES });
		const host = await renderCheckout(
			inCurrency(recordingTransport(transport, order), "KES"),
			{ onCurrencyChange },
		);
		act(() => methodRadio(host, "Stablecoins (USD)").click());
		await flush(400);
		expect(onCurrencyChange).toHaveBeenCalledWith("USD");
		expect(methodRadio(host, "Stablecoins (USD)").checked).toBe(true);
		expect(host.querySelector('input[autocomplete="tel"]')).toBeNull();
		expect(payButton(host)).toBeNull();
		expect(host.textContent).not.toContain("Approve the payment on your phone");
		expect(title(host)).toBe(C.chooseAssetTitle);
		await press(host, C.continueLabel);
		expect(order).toEqual(["switch:USD", "pay:stablecoin"]);
	});

	it("renders server-authoritative totals, switches to USD totals only, and ignores status=succeeded prop when client is passed", async () => {
		const order: string[] = [];
		const base = simulatedTransport({ options: TWO_CURRENCIES });
		const authoritative: CheckoutTransport = {
			paymentOptions: async (signal) => ({
				...(await base.paymentOptions(signal)),
				currency: "KES",
				totals: {
					currency: "KES",
					subtotal: 150_000,
					discount: 0,
					tax: 0,
					total: 150_000,
					lineItems: [
						{
							description: "Server Plan",
							quantity: 1,
							unitAmount: 150_000,
							amount: 150_000,
							discountAmount: 0,
							taxAmount: 0,
						},
					],
				},
			}),
			switchCurrency: async (currency, signal) => {
				order.push(`switch:${currency}`);
				await base.switchCurrency(currency, signal);
				return {
					currency: "USD",
					subtotal: 1_150,
					discount: 0,
					tax: 0,
					total: 1_150,
					lineItems: [
						{
							description: "Server Plan",
							quantity: 1,
							unitAmount: 1_150,
							amount: 1_150,
							discountAmount: 0,
							taxAmount: 0,
						},
					],
				};
			},
			pay: (input, signal) => {
				order.push(
					`pay:${"type" in input.selection ? input.selection.type : "saved"}`,
				);
				return base.pay(input, signal);
			},
			attempt: (signal) => base.attempt(signal),
			reportTransaction: (input, signal) =>
				base.reportTransaction(input, signal),
		};

		const setData = vi.spyOn(NumberFlowLite.prototype, "data", "set");
		try {
			const host = await renderCheckout(authoritative, {
				status: "succeeded",
				price: 1,
				total: 1,
				items: [{ name: "Spoofed Item", amount: 1 }],
				locales: "en-US",
			});

			expect(host.querySelector(".senly-checkout__success")).toBeNull();
			const kesOrderText =
				host.querySelector(".senly-checkout__order")?.textContent ?? "";
			const kesRendered = setData.mock.calls.map(
				([arg]) => arg?.valueAsString ?? "",
			);
			expect(kesOrderText).toContain("Server Plan");
			expect(kesOrderText).not.toContain("Spoofed Item");
			expect(kesRendered.some((text) => text.includes("1,500"))).toBe(true);
			expect(kesRendered.some((text) => text.includes("KES"))).toBe(true);

			setData.mockClear();
			act(() => methodRadio(host, "Stablecoins (USD)").click());
			await flush(400);

			const usdRendered = setData.mock.calls.map(
				([arg]) => arg?.valueAsString ?? "",
			);
			expect(usdRendered.some((text) => text.includes("11.50"))).toBe(true);
			expect(usdRendered.some((text) => text.includes("USD"))).toBe(true);
			expect(usdRendered.some((text) => text.includes("KES"))).toBe(false);
			expect(usdRendered.some((text) => text.includes("1,500"))).toBe(false);

			await press(host, C.continueLabel);
			expect(order).toEqual(["switch:USD", "pay:stablecoin"]);
		} finally {
			setData.mockRestore();
		}
	});

	it("keeps the previous row and shows an inline error when the switch is refused", async () => {
		const onCurrencyChange = vi.fn();
		const transport = simulatedTransport({ options: TWO_CURRENCIES });
		transport.gates.switchCurrency.failNext(
			new Error("transaction_in_progress"),
		);
		const host = await renderCheckout(inCurrency(transport, "KES"), {
			onCurrencyChange,
		});
		act(() => methodRadio(host, "Stablecoins (USD)").click());
		await flush();
		expect(onCurrencyChange).not.toHaveBeenCalled();
		expect(methodRadio(host, "Mobile money (KES)").checked).toBe(true);
		expect(
			host.querySelector('.senly-checkout__field-error[role="alert"]')
				?.textContent,
		).toBe(CHECKOUT_DEFAULTS.currencySwitchFailedMessage);
		expect(host.querySelector('input[autocomplete="tel"]')).not.toBeNull();
	});

	it("validates the contact fields on the panel's first action and focuses the first invalid one", async () => {
		const transport = simulatedTransport();
		const host = await renderCheckout(transport, { defaultEmail: "" });
		await press(host, C.continueLabel);
		const email = host.querySelector<HTMLInputElement>('input[type="email"]');
		expect(email?.getAttribute("aria-invalid")).toBe("true");
		expect(document.activeElement).toBe(email);
		expect(transport.gates.pay.calls).toHaveLength(0);
		expect(title(host)).toBe(C.chooseAssetTitle);
	});
});

describe("Checkout mobile money through a client", () => {
	const APPROVING: MobileMoneyAttemptView = {
		type: "mobile_money",
		id: "att_mm_1",
		stage: "awaiting_approval",
		network: "mpesa",
		reference: null,
		expiresAt: null,
		serverTime: null,
	};

	function mobileMoneyTransport() {
		const transport = simulatedTransport({ options: TWO_CURRENCIES });
		let view: MobileMoneyAttemptView | null = null;
		const polls: number[] = [];
		const wrapped: CheckoutTransport = {
			...inCurrency(transport, "KES"),
			attempt: async () => {
				polls.push(Date.now());
				return view;
			},
		};
		return {
			transport,
			wrapped,
			polls,
			set: (next: MobileMoneyAttemptView) => {
				view = next;
			},
		};
	}

	async function payByPhone(host: HTMLElement) {
		const button = payButton(host);
		if (!button) throw new Error("expected pay button");
		act(() => button.click());
		await flush();
	}

	it("shows Checkout's receipt with the reference once the attempt succeeds", async () => {
		const mm = mobileMoneyTransport();
		const host = await renderCheckout(mm.wrapped, {
			defaultPhoneNumber: "0712 345 678",
		});
		await payByPhone(host);
		expect(mm.transport.gates.pay.calls[0]?.args[0].selection).toMatchObject({
			type: "mobile_money",
			network: "mpesa",
			channel: "prompt",
		});
		mm.set(APPROVING);
		await flush(3_000);
		expect(host.textContent).not.toContain("SKI7F3K2QX");
		mm.set({ ...APPROVING, stage: "succeeded", reference: "SKI7F3K2QX" });
		await flush(3_000 + 1_400);
		expect(host.querySelector(".senly-checkout__mono")?.textContent).toBe(
			"SKI7F3K2QX",
		);
	});

	it("shows the failure, offers to send the prompt again and stops polling once the attempt fails", async () => {
		const mm = mobileMoneyTransport();
		const host = await renderCheckout(mm.wrapped, {
			defaultPhoneNumber: "0712 345 678",
		});
		await payByPhone(host);
		mm.set({ ...APPROVING, stage: "failed" });
		await flush(3_000);
		expect(host.querySelector('[role="alert"]')?.textContent).toBe(
			"M-Pesa did not confirm the payment.",
		);
		expect(host.querySelector(".senly-checkout__retry")?.textContent).toBe(
			CHECKOUT_DEFAULTS.resendPromptLabel,
		);
		const polled = mm.polls.length;
		await flush(30_000);
		expect(mm.polls).toHaveLength(polled);
	});

	it("shows the PIN hint and counts down the time left to approve, then waits for M-Pesa", async () => {
		const mm = mobileMoneyTransport();
		const host = await renderCheckout(mm.wrapped, {
			defaultPhoneNumber: "0712 345 678",
		});
		await payByPhone(host);
		const serverNow = Date.now();
		mm.set({
			...APPROVING,
			expiresAt: new Date(serverNow + 4 * 60_000).toISOString(),
			serverTime: new Date(serverNow).toISOString(),
		});
		await flush(3_000);
		const approve = () =>
			host.querySelector(".senly-checkout__approve")?.textContent ?? "";
		expect(approve()).toContain(
			"Enter the M-Pesa PIN on the phone prompt. Checkout never asks for the PIN.",
		);
		expect(approve()).toContain("Time left to approve: 4:00");
		await flush(60_000);
		expect(approve()).toMatch(/Time left to approve: 3:0\d/);
		expect(
			host.querySelector('[role="status"][aria-live="polite"]')?.textContent,
		).not.toContain("Time left");
		await flush(3 * 60_000);
		expect(approve()).toContain("Waiting for M-Pesa to confirm");
	});
});

describe("Checkout stablecoin wallet path", () => {
	function walletSetup(transport = simulatedTransport()) {
		const connector = simulatedConnector({
			wallets: [SIMULATED_INJECTED_WALLET],
		});
		return {
			transport,
			connector,
			family: simulatedFamilyClient(connector),
		};
	}

	it("keeps Continue in place, delays progress and restores the choice on a failed reservation", async () => {
		const { transport, family } = walletSetup();
		transport.gates.pay.hold();
		const host = await renderCheckout(transport, { wallets: [family] });
		const button = control(host, C.continueLabel);
		const choice = Array.from(
			host.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
		).find((option) => option.value === "polygon");
		if (!choice) throw new Error("Missing Polygon option");
		act(() => choice.click());
		await flush();
		await press(host, C.continueLabel);
		expect(button.getAttribute("aria-disabled")).toBe("true");
		expect(choice.closest("fieldset")?.disabled).toBe(true);
		await flush(149);
		expect(button.textContent).toBe(C.continueLabel);
		expect(button.hasAttribute("data-pending")).toBe(false);
		await flush(1);
		expect(control(host, "Reserving amount…")).toBe(button);
		expect(button.getAttribute("aria-busy")).toBe("true");
		expect(button.hasAttribute("data-pending")).toBe(true);
		await press(host, "Reserving amount…");
		expect(transport.gates.pay.calls).toHaveLength(1);
		transport.gates.pay.reject(new Error("connection lost"));
		await flush();
		expect(control(host, C.continueLabel)).toBe(button);
		expect(button.getAttribute("aria-disabled")).not.toBe("true");
		expect(choice.checked).toBe(true);
		expect(choice.closest("fieldset")?.disabled).toBe(false);
		expect(host.textContent).toContain(C.reserveFailedNote);
		transport.gates.pay.release();
		await press(host, C.continueLabel);
		expect(transport.gates.pay.calls).toHaveLength(2);
		expect(control(host, C.connectWalletLabel)).toBeTruthy();
	});

	it("continues without payment details, a transfer or more polling when nothing is due", async () => {
		const { transport, connector, family } = walletSetup();
		transport.gates.pay.hold();
		const props = { wallets: [family], onContinue: vi.fn() };
		const host = await renderCheckout(transport, props);
		await press(host, C.continueLabel);
		transport.gates.pay.resolve({ nextAction: { type: "complete" } });
		await flush();
		const polls = transport.gates.attempt.calls.length;
		await flush(10_000);
		const success = host.querySelector(".senly-checkout__success");
		expect(success?.textContent).toContain("No payment required");
		expect(success?.textContent).not.toMatch(
			/Amount paid|Paid with|Reference|USDC/,
		);
		expect(success?.querySelector("a")).toBeNull();
		expect(connector.gates.send.calls).toHaveLength(0);
		expect(transport.gates.pay.calls).toHaveLength(1);
		expect(transport.gates.attempt.calls).toHaveLength(polls);
		expect(props.onContinue).not.toHaveBeenCalled();
		await press(host, "Continue");
		expect(props.onContinue).toHaveBeenCalledTimes(1);
	});

	it("walks from the token choice to the receipt", async () => {
		const { transport, connector, family } = walletSetup();
		const host = await renderCheckout(transport, { wallets: [family] });
		await press(host, C.continueLabel);
		expect(title(host)).toBe("Pay 10.354213 USDC");
		expect(document.activeElement).toBe(
			host.querySelector(".senly-checkout__stablecoin-title"),
		);
		await press(host, C.connectWalletLabel);
		await flush(500);
		expect(title(host)).toBe(C.connectWalletTitle);
		expect(rowNames(host)).toEqual(["MetaMask, installed"]);
		expect(control(host, C.noWalletLinkLabel)).toBeTruthy();
		await press(host, fill(C.installedWalletName, { wallet: "MetaMask" }));
		await flush();
		expect(title(host)).toBe(C.reviewTitle);
		expect(host.querySelector(".senly-checkout__stablecoin-back")).toBeNull();
		expect(
			host.querySelector(".senly-checkout__stablecoin-account")?.textContent,
		).toContain(C.disconnectLabel);
		const address = host.querySelector(
			".senly-checkout__stablecoin-account-address",
		);
		expect(address?.textContent).toBe("0x71C7…d8976F");
		expect(address?.getAttribute("title")).toBe(
			"0x71C7656EC7ab88b098defB751B7401B5f6d8976F",
		);
		expect(host.textContent).toContain(
			"The wallet shows a separate network fee, paid in ETH.",
		);
		await press(host, "Pay 10.354213 USDC");
		await flush();
		expect(title(host)).toBe(C.sentTitle);
		expect(connector.gates.send.calls).toHaveLength(1);
		expect(connector.gates.send.calls[0]!.args[0]).toMatchObject({
			to: SIMULATED_RECIPIENT,
			amount: "10354213",
		});
		const txId = `0x${"1".padStart(64, "0")}`;
		transport.update({ stage: "detected", txId });
		await flush(3000);
		expect(title(host)).toBe(C.transferSeenTitle);
		transport.update({ stage: "confirming" });
		await flush(3000);
		expect(title(host)).toBe(C.confirmingTitle);
		transport.update({ stage: "succeeded" });
		await flush(3000);
		await flush(3000);
		const success = host.querySelector(".senly-checkout__success")!;
		expect(success).not.toBeNull();
		expect(success.textContent).toContain("USDC on Base");
		expect(success.textContent).toContain("0x0000…000001");
		const explorer = control(host, "View on Basescan");
		expect(explorer.tagName).toBe("A");
		expect(explorer.getAttribute("href")).toBe(
			`https://basescan.org/tx/${txId}`,
		);
	});

	async function succeed(transport: SimulatedTransport) {
		transport.update({
			stage: "succeeded",
			txId: `0x${"1".padStart(64, "0")}`,
		});
		await flush(3000);
		await flush(3000);
	}

	it("moves focus to the receipt heading after a keyboard user pays from the wallet", async () => {
		const { transport, family } = walletSetup();
		const host = await renderCheckout(transport, {
			wallets: [family],
			mode: "subscription",
		});
		await reviewWithMetaMask(host);
		const pay = control(host, "Pay 10.354213 USDC");
		act(() => pay.focus());
		expect(document.activeElement).toBe(pay);
		await press(host, "Pay 10.354213 USDC");
		await succeed(transport);
		const heading = host.querySelector(".senly-checkout__success-title");
		expect(heading?.textContent).toBe("Subscription started");
		expect(document.activeElement).toBe(heading);
	});

	it("keeps focus on an element outside Checkout when the receipt appears", async () => {
		const { transport, family } = walletSetup();
		const host = await renderCheckout(transport, {
			wallets: [family],
			mode: "subscription",
		});
		await reviewWithMetaMask(host);
		await press(host, "Pay 10.354213 USDC");
		const outside = document.createElement("button");
		document.body.append(outside);
		act(() => outside.focus());
		await succeed(transport);
		expect(
			host.querySelector(".senly-checkout__success-title")?.textContent,
		).toBe("Subscription started");
		expect(document.activeElement).toBe(outside);
	});

	it("checks once before payment and clears the shortfall on return from funding", async () => {
		const { transport, connector, family } = walletSetup();
		let amount = "6000000";
		const getBalance = vi.fn(async () => ({
			assetId: BASE.assets[0]!.assetId,
			amount,
			decimals: 6,
		}));
		family.connector.getBalance = getBalance;
		const host = await renderCheckout(transport, {
			wallets: [family],
			checkWalletBalance: true,
			fundingLinks: { base: { USDC: "https://example.com/fund" } },
		});
		expect(getBalance).not.toHaveBeenCalled();
		await reviewWithMetaMask(host);
		await flush(3000);
		expect(getBalance).toHaveBeenCalledTimes(1);
		expect(host.textContent).toContain("4.354213 more USDC needed on Base");
		expect(host.textContent).toContain("This wallet holds 6 USDC.");
		expect(
			host.querySelector(".senly-checkout__funding-link")?.getAttribute("href"),
		).toBe("https://example.com/fund");
		expect(control(host, "Pay 10.354213 USDC").hasAttribute("disabled")).toBe(
			false,
		);
		amount = "10354213";
		act(() => {
			window.dispatchEvent(new Event("focus"));
		});
		await flush();
		expect(getBalance).toHaveBeenCalledTimes(2);
		expect(host.querySelector(".senly-checkout__shortfall")).toBeNull();
		expect(connector.gates.send.calls).toHaveLength(0);
	});

	it("offers the merchant's exact funding link after a token shortfall until the reservation expires", async () => {
		const { transport, connector, family } = walletSetup(
			simulatedTransport({
				attempt: {
					expiresAt: new Date(
						Date.parse(SIMULATED_SERVER_TIME) + 5000,
					).toISOString(),
				},
			}),
		);
		const href = "https://fund.example.com/base/usdc";
		const host = await renderCheckout(transport, {
			wallets: [family],
			fundingLinks: { [BASE.id]: { [BASE.assets[0]!.assetId]: href } },
		});
		const fundingLink = () =>
			host.querySelector(".senly-checkout__funding-link");
		await reviewWithMetaMask(host);
		expect(fundingLink()).toBeNull();
		connector.gates.send.failNext(
			new WalletConnectorError("insufficient_funds"),
		);
		await press(host, "Pay 10.354213 USDC");
		const link = control(
			host,
			fill(C.fundingLinkLabel, { host: "fund.example.com" }),
		);
		expect(link.tagName).toBe("A");
		expect(link.getAttribute("href")).toBe(href);
		expect(link.getAttribute("target")).toBe("_blank");
		expect(link.getAttribute("rel")).toBe("noopener noreferrer");
		expect(link.getAttribute("referrerpolicy")).toBe("no-referrer");
		const warning = link.closest('[role="alert"]');
		expect(warning?.textContent).toContain("Not enough USDC on Base");
		expect(warning?.textContent).toContain(
			"Nothing was sent. Add USDC to this wallet, then try again.",
		);
		expect(warning?.querySelector("bdi")?.textContent).toBe(
			new URL(link.getAttribute("href")!).hostname,
		);
		expect(control(host, "Retry payment · 10.354213 USDC")).toBeTruthy();
		link.addEventListener("click", (event) => event.preventDefault());
		act(() => link.click());
		expect(fundingLink()).toBe(link);
		await flush(5000);
		expect(fundingLink()).toBeNull();
		expect(title(host)).toBe(C.reviewTitle);
		expect(transport.gates.pay.calls).toHaveLength(1);
		expect(connector.gates.send.calls).toHaveLength(1);
	});

	it("clears the shortfall notice and funding link on an account change on the same network", async () => {
		const { transport, connector, family } = walletSetup();
		const host = await renderCheckout(transport, {
			wallets: [family],
			fundingLinks: {
				base: {
					[BASE.assets[0]!.assetId]: "https://fund.example.com/base/usdc",
				},
			},
		});
		await reviewWithMetaMask(host);
		connector.gates.send.failNext(
			new WalletConnectorError("insufficient_funds"),
		);
		await press(host, "Pay 10.354213 USDC");
		const warning = "Not enough USDC on Base";
		const fundingLink = () =>
			host.querySelector(".senly-checkout__funding-link");
		expect(host.textContent).toContain(warning);
		expect(fundingLink()).not.toBeNull();

		act(() =>
			connector.emit({
				type: "account",
				account: SIMULATED_ACCOUNT.toLowerCase(),
			}),
		);
		expect(host.textContent).toContain(warning);
		expect(fundingLink()).not.toBeNull();

		act(() =>
			connector.emit({
				type: "account",
				account: "0x1111111111111111111111111111111111111111",
			}),
		);
		expect(host.textContent).not.toContain(warning);
		expect(fundingLink()).toBeNull();
		expect(control(host, "Pay 10.354213 USDC")).toBeTruthy();
		expect(transport.gates.pay.calls).toHaveLength(1);
		expect(connector.gates.send.calls).toHaveLength(1);
	});

	it("keeps the existing shortfall notice without a configured funding destination", async () => {
		const { transport, connector, family } = walletSetup();
		const host = await renderCheckout(transport, { wallets: [family] });
		await reviewWithMetaMask(host);
		connector.gates.send.failNext(
			new WalletConnectorError("insufficient_funds"),
		);
		await press(host, "Pay 10.354213 USDC");
		expect(host.textContent).toContain(
			fill(C.fundsNote, { asset: "USDC", network: BASE.name }),
		);
		expect(host.querySelector(".senly-checkout__funding-link")).toBeNull();
	});

	it("renders no Pay or send control after a send whose outcome is unknown, then moves on once the transfer is seen", async () => {
		const { transport, connector, family } = walletSetup();
		connector.gates.send.failNext(new WalletConnectorError("outcome_unknown"));
		const host = await renderCheckout(transport, { wallets: [family] });
		await reviewWithMetaMask(host);
		await press(host, "Pay 10.354213 USDC");
		await flush(300);
		expect(title(host)).toBe("Checking for payment on Base");
		expect(
			host.querySelectorAll(
				'.senly-checkout__progress-stop[data-state="done"]',
			),
		).toHaveLength(0);
		const panel = host.querySelector(".senly-checkout__stablecoin")!;
		expect(
			panel.querySelector(".senly-checkout__stablecoin-primary"),
		).toBeNull();
		expect(
			panel.querySelectorAll("button:not(.senly-checkout__stablecoin-back)"),
		).toHaveLength(0);
		expect(payButton(host)).toBeNull();
		expect(connector.gates.send.calls).toHaveLength(1);
		transport.update({
			stage: "detected",
			txId: `0x${"1".padStart(64, "0")}`,
		});
		await flush(3000);
		expect(title(host)).toBe("Transfer seen");
	});
});

describe("Checkout stablecoin manual path", () => {
	it("encodes the bare address in the QR on a network whose payment link is unverified, emphasises its first and last six characters and asks to compare it in the wallet", async () => {
		const networks: readonly StablecoinNetworkOption[] = [POLYGON];
		const transport = simulatedTransport({
			networks,
			attempt: { paymentUri: PAYMENT_URI },
		});
		const host = await renderCheckout(transport);
		await press(host, C.continueLabel);
		expect(title(host)).toBe("Send 10.354213 USDC");
		const svg = host.querySelector<SVGSVGElement>('svg[role="img"]');
		expect(svg?.getAttribute("aria-label")).toBe(
			"QR code for the Polygon address",
		);
		expect(rasterize(svg!)).toBe(SIMULATED_RECIPIENT);
		expect(host.textContent).toContain(C.lookAlikeWarning);
		const block = host.querySelector(
			".senly-checkout__stablecoin-address-block",
		);
		expect(block?.textContent).toBe(SIMULATED_RECIPIENT);
		expect(
			[...(block?.querySelectorAll(".senly-checkout__address-edge") ?? [])].map(
				(edge) => edge.textContent,
			),
		).toEqual(["0x8ba1", "4DBA72"]);
		expect(host.textContent).toContain("10.354213");
	});

	it.each(["de-DE", "fr-FR", "en-KE"])(
		"copies 7.754213 with six decimals and a dot separator in locale %s",
		async (locale) => {
			const writeText = vi.fn(async () => undefined);
			Object.defineProperty(navigator, "clipboard", {
				value: { writeText },
				configurable: true,
			});
			const transport = simulatedTransport({
				networks: [POLYGON],
				attempt: { amount: "7754213", remaining: "7754213" },
			});
			const host = await renderCheckout(transport, { locales: locale });
			await press(host, C.continueLabel);
			await press(host, C.copyAmountName);
			expect(writeText).toHaveBeenCalledWith("7.754213");
		},
	);

	it("changes no step, pill or progress stop when a made-up transaction ID is submitted", async () => {
		const transport = simulatedTransport({
			networks: [POLYGON],
			attempt: { amount: "7754213", remaining: "7754213" },
		});
		const host = await renderCheckout(transport);
		await press(host, C.continueLabel);
		const stepBefore = host
			.querySelector(".senly-checkout__stablecoin")
			?.getAttribute("data-step");
		const pillBefore = host.querySelector(
			".senly-checkout__amount-card-countdown",
		)?.textContent;
		await press(host, C.transactionIdLabel);
		const input = host.querySelector<HTMLInputElement>(
			".senly-checkout__stablecoin-txid input",
		);
		act(() => {
			Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set?.call(input, "0xmadeup_fake_tx_id");
			input!.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await press(host, C.transactionIdSubmitLabel);
		expect(
			host.querySelector(".senly-checkout__amount-card-countdown")?.textContent,
		).toBe(pillBefore);
		await flush(3000);
		expect(transport.gates.reportTransaction.calls).toHaveLength(1);
		expect(
			host
				.querySelector(".senly-checkout__stablecoin")
				?.getAttribute("data-step"),
		).toBe(stepBefore);
		expect(host.querySelector(".senly-checkout__progress")).toBeNull();
	});

	it("pauses the countdown and shows the delayed note when networkDelayed is true, then builds the receipt link from the server template with no quotes or dual totals", async () => {
		const customNetwork: StablecoinNetworkOption = {
			...POLYGON,
			explorerName: "CustomScan",
			explorerTxUrl: "https://custom.explorer.test/tx/{tx}",
		};
		const transport = simulatedTransport({
			networks: [customNetwork],
			attempt: { amount: "7754213", remaining: "7754213" },
		});
		const host = await renderCheckout(transport, {
			price: "USD 7.75",
			total: "USD 7.75",
		});
		expect(host.textContent).not.toMatch(/\bquote\b|exchange rate|KES/i);
		await press(host, C.continueLabel);
		expect(host.textContent).toContain("7.754213 USDC");
		expect(host.textContent).toContain("USD 7.75");
		expect(host.textContent).not.toMatch(/\bquote\b|exchange rate|KES/i);

		transport.update({ networkDelayed: true });
		await flush(3000);
		expect(host.textContent).toContain("Polygon is delayed");
		const countdown = host.querySelector(
			".senly-checkout__amount-card-countdown",
		);
		expect(countdown?.hasAttribute("data-paused")).toBe(true);
		const frozenText = countdown?.textContent;
		await flush(15_000);
		expect(
			host.querySelector(".senly-checkout__amount-card-countdown")?.textContent,
		).toBe(frozenText);

		const txId = `0x${"a".repeat(64)}`;
		transport.update({ stage: "detected", txId, networkDelayed: false });
		await flush(3000);
		expect(title(host)).toBe(C.transferSeenTitle);
		expect(host.textContent).not.toMatch(/\bquote\b|exchange rate|KES/i);

		transport.update({ stage: "confirming" });
		await flush(3000);
		expect(title(host)).toBe(C.confirmingTitle);

		transport.update({ stage: "succeeded" });
		await flush(3000);
		await flush(3000);
		const explorer = control(host, "View on CustomScan");
		expect(explorer.tagName).toBe("A");
		expect(explorer.getAttribute("href")).toBe(
			`https://custom.explorer.test/tx/${txId}`,
		);
		expect(host.textContent).not.toMatch(/\bquote\b|exchange rate|KES/i);
	});

	it("leaves the payment method unchanged with no switch error when switchCurrency aborts", async () => {
		const transport = simulatedTransport({
			options: TWO_CURRENCIES,
		});
		const switchCurrency = vi.fn(async () => {
			throw new DOMException("aborted", "AbortError");
		});
		const client = createCheckoutClient({
			transport: {
				paymentOptions: async () => ({
					currency: "KES",
					options: TWO_CURRENCIES,
				}),
				switchCurrency,
				pay: transport.pay,
				attempt: transport.attempt,
				reportTransaction: transport.reportTransaction,
			},
		});
		const host = await renderCheckout(transport, { client });
		await flush(100);
		act(() => {
			methodRadio(host, "Stablecoins (USD)").click();
		});
		await flush(100);
		expect(switchCurrency).toHaveBeenCalledTimes(1);
		expect(host.querySelector(".senly-checkout__field-error")).toBeNull();
		expect(
			[...host.querySelectorAll('[role="alert"]')].flatMap((el) => {
				const text = el.textContent?.trim();
				return text ? [text] : [];
			}),
		).toEqual([]);
		expect(methodRadio(host, "Stablecoins (USD)").checked).toBe(false);
	});
});

describe("Checkout stablecoin on a phone", () => {
	beforeEach(() => {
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
	});

	it("lists the phone rows in the fixed order as app links and shows no QR until asked", async () => {
		const transport = simulatedTransport({
			attempt: { paymentUri: PAYMENT_URI },
		});
		const connector = simulatedConnector({
			wallets: [],
			walletConnect: simulatedWalletConnect(),
		});
		const family = simulatedFamilyClient(connector, () => [
			{
				walletId: "io.metamask",
				name: "MetaMask",
				href: "metamask://dapp/checkout.senly.dev",
			},
		]);
		const host = await renderCheckout(transport, { wallets: [family] });
		await press(host, C.continueLabel);
		await flush(400);
		expect(title(host)).toBe("Pay 10.354213 USDC");
		const rows = walletRows(host);
		expect(rowNames(host)).toEqual([
			"Open in MetaMask",
			C.sendFromPhoneWalletLabel,
			C.anotherWalletName,
			C.copyAmountAndAddressLabel,
			C.payFromAnotherDeviceLabel,
		]);
		expect(rows[0]!.tagName).toBe("A");
		expect(rows[0]!.getAttribute("href")).toBe(
			"metamask://dapp/checkout.senly.dev",
		);
		expect(rows[1]!.tagName).toBe("A");
		expect(rows[1]!.getAttribute("href")).toBe(PAYMENT_URI);
		expect(host.querySelector('svg[role="img"]')).toBeNull();
		await press(host, C.copyAmountAndAddressLabel);
		expect(title(host)).toBe("Send 10.354213 USDC");
		expect(host.querySelector('svg[role="img"]')).toBeNull();
		await press(host, C.payFromAnotherDeviceLabel);
		expect(host.querySelector('svg[role="img"]')).not.toBeNull();
	});

	it("lists Open in TronLink on Tron with no WalletConnect row and no send-from-phone row", async () => {
		const tron: StablecoinNetworkOption = {
			id: "tron",
			family: "tron",
			chainId: "tron:728126428",
			name: "Tron",
			feeAsset: "TRX",
			explorerName: "Tronscan",
			explorerTxUrl: "https://tronscan.org/#/transaction/{tx}",
			expectedWaitSeconds: 60,
			paymentUriVerified: false,
			assets: [
				{
					symbol: "USDT",
					assetId: "tron:728126428/trc20:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
					decimals: 6,
				},
			],
			walletConnectProjectId: null,
		};
		const transport = simulatedTransport({
			networks: [tron],
			attempt: {
				amount: "10350000",
				remaining: "10350000",
				decimals: 6,
				address: "TAM9XFmGTLWgGNgZw3eXwaXmLqEExLtzFd",
				paymentUri: null,
			},
		});
		const host = await renderCheckout(transport, { wallets: [tronWallets()] });
		await press(host, C.continueLabel);
		await flush(400);
		expect(title(host)).toBe("Pay 10.350000 USDT");
		expect(rowNames(host)).toEqual([
			fill(C.openInWalletName, { wallet: "TronLink" }),
			C.copyAmountAndAddressLabel,
			C.payFromAnotherDeviceLabel,
		]);
		expect(walletRows(host)[0]!.getAttribute("href")).toMatch(
			/^tronlinkoutside:\/\/pull\.activity\?param=/,
		);
	});

	it("lists an installed wallet first and an on-phone wallet second", async () => {
		const phantom: WalletInfo = {
			id: "app.phantom",
			name: "Phantom",
			icon: null,
			via: "mobile_wallet_adapter",
		};
		const connector = simulatedConnector({
			wallets: [phantom, SIMULATED_INJECTED_WALLET],
			walletConnect: simulatedWalletConnect(),
		});
		const family = simulatedFamilyClient(connector, () => [
			{
				walletId: "com.trustwallet",
				name: "Trust Wallet",
				href: "trust://open_url?url=https://checkout.senly.dev",
			},
		]);
		const host = await renderCheckout(
			simulatedTransport({ attempt: { paymentUri: PAYMENT_URI } }),
			{ wallets: [family] },
		);
		await press(host, C.continueLabel);
		await press(host, "Connect wallet");
		await flush(400);
		expect(rowNames(host)).toEqual([
			"MetaMask, installed",
			"Phantom, on this phone",
			"Open in Trust Wallet",
			"Send from a wallet on this phone",
			"Another wallet, through WalletConnect",
			"Copy amount and address",
			"Pay from another device",
		]);
	});

	it("warns on both rows when two installed wallets announce the same name", async () => {
		const connector = simulatedConnector({
			wallets: [
				SIMULATED_INJECTED_WALLET,
				{ ...SIMULATED_INJECTED_WALLET, id: "injected-2", icon: null },
			],
		});
		const host = await renderCheckout(simulatedTransport(), {
			wallets: [simulatedFamilyClient(connector)],
		});
		await press(host, C.continueLabel);
		await press(host, "Connect wallet");
		await flush(400);
		expect(rowNames(host).slice(0, 2)).toEqual([
			"MetaMask, installed. Two wallets use this name",
			"MetaMask, installed. Two wallets use this name",
		]);
		expect(
			[
				...host.querySelectorAll(
					'.senly-checkout__wallet-row-detail[data-tone="warning"]',
				),
			].map((detail) => detail.textContent),
		).toEqual([C.sharedNameLabel, C.sharedNameLabel]);
	});

	it("leaves out the app link, payment link and WalletConnect rows when none is available", async () => {
		const connector = simulatedConnector({ wallets: [] });
		const host = await renderCheckout(simulatedTransport(), {
			wallets: [simulatedFamilyClient(connector)],
		});
		await press(host, C.continueLabel);
		await flush(400);
		expect(title(host)).toBe("Pay 10.354213 USDC");
		expect(rowNames(host)).toEqual([
			"Copy amount and address",
			"Pay from another device",
		]);
	});

	it("opens each WalletConnect pairing row as an app link", async () => {
		const walletConnect = simulatedWalletConnect({
			links: [
				{
					walletId: "com.trustwallet",
					name: "Trust Wallet",
					href: "trust://wc?uri=wc%3A7f6e504b",
				},
			],
		});
		walletConnect.gate.hold();
		const connector = simulatedConnector({ wallets: [], walletConnect });
		const host = await renderCheckout(simulatedTransport(), {
			wallets: [simulatedFamilyClient(connector)],
		});
		await press(host, C.continueLabel);
		await flush(400);
		await press(host, "Another wallet, through WalletConnect");
		await flush(400);
		expect(rowNames(host)).toEqual(["Open Trust Wallet", "Other wallet"]);
		expect(
			walletRows(host).map((row) => [row.tagName, row.getAttribute("href")]),
		).toEqual([
			["A", "trust://wc?uri=wc%3A7f6e504b"],
			["A", SIMULATED_PAIRING_URI],
		]);
	});

	it("links the Approve step to the wallet app", async () => {
		const connector = simulatedConnector({
			wallets: [SIMULATED_INJECTED_WALLET],
			appLink: "metamask://dapp/checkout.senly.dev",
		});
		connector.gates.send.hold();
		const host = await renderCheckout(simulatedTransport(), {
			wallets: [simulatedFamilyClient(connector)],
		});
		await reviewWithMetaMask(host);
		await press(host, "Pay 10.354213 USDC");
		expect(title(host)).toBe("Approve in MetaMask");
		const open = control(host, "Open MetaMask");
		expect(open.tagName).toBe("A");
		expect(open.getAttribute("href")).toBe(
			"metamask://dapp/checkout.senly.dev",
		);
	});
});

describe("Checkout stablecoin panel lifecycle", () => {
	it("resumes the stablecoin panel when the server session is in its currency", async () => {
		const host = await renderCheckout(
			simulatedTransport({ options: TWO_CURRENCIES }),
		);
		expect(methodRadio(host, "Stablecoins (USD)").checked).toBe(true);
		expect(title(host)).toBe(C.chooseAssetTitle);
		expect(payButton(host)).toBeNull();
	});

	it("cancels the pending balance read and disconnects the wallet on unmount", async () => {
		const transport = simulatedTransport();
		const connector = simulatedConnector({
			wallets: [SIMULATED_INJECTED_WALLET],
		});
		const family = simulatedFamilyClient(connector);
		const aborted = vi.fn();
		family.connector.getBalance = (_, signal) =>
			new Promise((_, reject) => {
				signal.addEventListener(
					"abort",
					() => {
						aborted();
						reject(signal.reason);
					},
					{ once: true },
				);
			});
		const host = await renderCheckout(transport, {
			checkWalletBalance: true,
			wallets: [family],
		});
		await press(host, C.continueLabel);
		await press(host, C.connectWalletLabel);
		await flush(500);
		await press(host, fill(C.installedWalletName, { wallet: "MetaMask" }));
		await flush();
		expect(title(host)).toBe(C.reviewTitle);
		act(() => root?.unmount());
		root = null;
		await flush();
		expect(aborted).toHaveBeenCalledTimes(1);
		expect(connector.gates.disconnect.calls).toHaveLength(1);
	});

	it("stops polling the attempt when the panel unmounts", async () => {
		const transport = simulatedTransport();
		await renderCheckout(transport);
		await flush(10_000);
		act(() => root?.unmount());
		root = null;
		const calls = transport.gates.attempt.calls.length;
		await flush(30_000);
		expect(transport.gates.attempt.calls).toHaveLength(calls);
	});

	it("focuses the transaction ID field and returns focus to its toggle after submit", async () => {
		const transport = simulatedTransport({ networks: [POLYGON] });
		const host = await renderCheckout(transport);
		await press(host, C.continueLabel);
		await press(host, C.transactionIdLabel);
		const input = host.querySelector<HTMLInputElement>(
			".senly-checkout__stablecoin-txid input",
		);
		expect(document.activeElement).toBe(input);
		act(() => {
			Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set?.call(input, `0x${"2".repeat(64)}`);
			input!.dispatchEvent(new Event("input", { bubbles: true }));
		});
		await press(host, C.transactionIdSubmitLabel);
		expect(document.activeElement?.textContent).toBe(C.transactionIdLabel);
	});
});

describe("Checkout mobile-money client retry, zero-amount, and unmount", () => {
	const MOBILE_OPTIONS: readonly CheckoutPaymentOption[] = [
		{
			type: "mobile_money",
			currency: "KES",
			networks: [
				{ id: "mpesa", name: "M-Pesa" },
				{ id: "mtn", name: "MTN MoMo" },
			],
		},
	];

	function setPhone(host: HTMLElement, value: string) {
		const input = host.querySelector<HTMLInputElement>('input[type="tel"]');
		expect(input).not.toBeNull();
		act(() => {
			Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set?.call(input, value);
			input!.dispatchEvent(new Event("input", { bubbles: true }));
		});
	}

	async function clickPay(host: HTMLElement) {
		const button = payButton(host);
		expect(button).toBeInstanceOf(HTMLButtonElement);
		if (button instanceof HTMLButtonElement) {
			act(() => button.click());
		}
		await flush();
	}

	it("shows retry without onRetry, reuses Idempotency-Key on transport failure, and rotates key on edit or terminal server failure", async () => {
		const seenKeys: string[] = [];
		let failTransport = true;
		let serverAttempt: MobileMoneyAttemptView | null = null;
		const transport: CheckoutTransport = {
			paymentOptions: vi.fn(async () => ({
				currency: "KES",
				options: MOBILE_OPTIONS,
			})),
			switchCurrency: vi.fn(async () => {}),
			pay: vi.fn(async (input) => {
				seenKeys.push(input.idempotencyKey);
				if (failTransport) throw new Error("network down");
				return { nextAction: { type: "approve_on_phone" as const } };
			}),
			attempt: vi.fn(async () => serverAttempt),
			reportTransaction: vi.fn(async () => {}),
		};

		const host = await renderCheckout(transport, {
			defaultPhoneNumber: "+254712345678",
		});
		await clickPay(host);
		expect(seenKeys).toHaveLength(1);
		const retryButton = host.querySelector<HTMLButtonElement>(
			".senly-checkout__retry",
		);
		expect(retryButton).not.toBeNull();

		await press(host, CHECKOUT_DEFAULTS.retryLabel);
		expect(seenKeys).toHaveLength(2);
		expect(seenKeys[1]).toBe(seenKeys[0]);

		setPhone(host, "+254799887766");
		await flush();
		await press(host, CHECKOUT_DEFAULTS.retryLabel);
		expect(seenKeys).toHaveLength(3);
		expect(seenKeys[2]).not.toBe(seenKeys[1]);

		failTransport = false;
		serverAttempt = {
			type: "mobile_money",
			id: "att_mm_fail_1",
			stage: "failed",
			network: "mpesa",
			reference: null,
			expiresAt: null,
			serverTime: null,
		};
		await press(host, CHECKOUT_DEFAULTS.retryLabel);
		expect(seenKeys).toHaveLength(4);
		expect(seenKeys[3]).toBe(seenKeys[2]);
		await flush();

		serverAttempt = {
			type: "mobile_money",
			id: "att_mm_ok_2",
			stage: "succeeded",
			network: "mpesa",
			reference: "QAB999",
			expiresAt: null,
			serverTime: null,
		};
		await press(host, CHECKOUT_DEFAULTS.resendPromptLabel);
		expect(seenKeys).toHaveLength(5);
		expect(seenKeys[4]).not.toBe(seenKeys[3]);
		await flush(1500);
		expect(host.textContent).toContain("QAB999");
	});

	it("completes zero-amount sessions immediately without polling", async () => {
		const attempt = vi.fn(async () => null);
		const transport: CheckoutTransport = {
			paymentOptions: vi.fn(async () => ({
				currency: "KES",
				options: MOBILE_OPTIONS,
			})),
			switchCurrency: vi.fn(async () => {}),
			pay: vi.fn(async () => ({ nextAction: { type: "complete" as const } })),
			attempt,
			reportTransaction: vi.fn(async () => {}),
		};
		const host = await renderCheckout(transport, {
			defaultPhoneNumber: "+254712345678",
		});
		await clickPay(host);
		await flush(1500);
		expect(attempt).not.toHaveBeenCalled();
		const receipt = host.querySelector(".senly-checkout__success");
		expect(receipt?.textContent).toContain("No payment required");
		expect(receipt?.textContent).not.toContain("Amount paid");
		expect(receipt?.textContent).not.toContain("Paid with");
	});

	it("aborts in-flight pay on unmount and does not start polling", async () => {
		const deferred = Promise.withResolvers<{
			nextAction: { type: "approve_on_phone" };
		}>();
		let paySignal: AbortSignal | null = null;
		const attempt = vi.fn(async () => null);
		const transport: CheckoutTransport = {
			paymentOptions: vi.fn(async () => ({
				currency: "KES",
				options: MOBILE_OPTIONS,
			})),
			switchCurrency: vi.fn(async () => {}),
			pay: vi.fn((_input, signal) => {
				paySignal = signal;
				return deferred.promise;
			}),
			attempt,
			reportTransaction: vi.fn(async () => {}),
		};
		const host = await renderCheckout(transport, {
			defaultPhoneNumber: "+254712345678",
		});
		await clickPay(host);
		expect(paySignal).not.toBeNull();
		expect(paySignal!.aborted).toBe(false);
		act(() => root?.unmount());
		root = null;
		expect(paySignal!.aborted).toBe(true);
		deferred.resolve({ nextAction: { type: "approve_on_phone" } });
		await flush(5000);
		expect(attempt).not.toHaveBeenCalled();
	});
});

describe("Checkout stablecoin fee line on Tron", () => {
	const LEAVING_STEP =
		'[aria-hidden="true"], .senly-checkout__stablecoin-body--leaving';
	it("explains energy and bandwidth on the Tron network row and on the Send step", async () => {
		const transport = simulatedTransport({
			networks: [SIMULATED_TRON_NETWORK],
		});
		const host = await renderCheckout(transport);
		const feeLine =
			"Network fee paid in TRX. Sending USDT on Tron uses energy and bandwidth, which cost TRX.";
		const feeLines = () =>
			[...host.querySelectorAll(".senly-checkout__stablecoin-fee")].flatMap(
				(element) =>
					element.closest(LEAVING_STEP) === null
						? [element.textContent?.trim()]
						: [],
			);
		expect(feeLines()).toEqual([feeLine]);
		await press(host, C.continueLabel);
		expect(title(host)).toBe("Send 10.354213 USDT");
		expect(feeLines()).toEqual([feeLine]);
	});
});
