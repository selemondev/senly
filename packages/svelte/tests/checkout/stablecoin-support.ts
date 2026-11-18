import type {
	CheckoutPaymentOption,
	CheckoutTransport,
} from "@senly/billing-core";
import {
	SIMULATED_NETWORKS,
	type SimulatedTransport,
} from "@senly/billing-core/test-support";

export const BASE = SIMULATED_NETWORKS[0]!;
export const POLYGON = SIMULATED_NETWORKS[2]!;

export const TWO_CURRENCIES: readonly CheckoutPaymentOption[] = [
	{
		type: "mobile_money",
		currency: "KES",
		networks: [{ id: "mpesa", name: "M-Pesa" }],
	},
	{ type: "stablecoin", currency: "USD", networks: SIMULATED_NETWORKS },
];

export function recordingTransport(
	transport: SimulatedTransport,
	order: string[],
): CheckoutTransport {
	return {
		paymentOptions: (signal) => transport.paymentOptions(signal),
		switchCurrency: (currency, signal) => {
			order.push(`switch:${currency}`);
			return transport.switchCurrency(currency, signal);
		},
		pay: (input, signal) => {
			order.push(`pay:${input.selection.type}`);
			return transport.pay(input, signal);
		},
		attempt: (signal) => transport.attempt(signal),
		reportTransaction: (input, signal) =>
			transport.reportTransaction(input, signal),
	};
}

export function inCurrency(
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

export function control(host: HTMLElement, name: string): HTMLElement {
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

export function methodRadio(
	host: HTMLElement,
	label: string,
): HTMLInputElement {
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

export function title(host: HTMLElement) {
	return host.querySelector(".senly-checkout__stablecoin-title")?.textContent;
}

export function payButton(host: HTMLElement) {
	return host.querySelector(".senly-checkout__pay");
}
