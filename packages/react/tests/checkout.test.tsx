// @vitest-environment happy-dom
import {
	CHECKOUT_DEFAULTS,
	CHECKOUT_RECEIPT_DELAY_MS,
	CHECKOUT_RECEIPT_EXIT_MS,
	createCheckoutClient,
} from "@senly/billing-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	Checkout,
	type CheckoutPaymentMethod,
	type CheckoutProps,
} from "../src/components/checkout";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const MPESA: CheckoutPaymentMethod[] = [
	{
		id: "mobile-money",
		kind: "mobile-money",
		label: "Mobile money",
		networks: [{ id: "mpesa", label: "M-Pesa" }],
	},
];

let root: Root | null = null;

function renderCheckout(props: Partial<CheckoutProps> = {}) {
	const host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	const base: CheckoutProps = {
		merchant: { name: "Senly Hono" },
		product: { name: "Pro" },
		price: "KES 100",
		total: "KES 100",
		paymentMethods: MPESA,
	};
	const render = (next: Partial<CheckoutProps>) =>
		act(() =>
			root?.render(
				next.client ? (
					<Checkout {...base} {...next} client={next.client} />
				) : (
					<Checkout
						{...base}
						{...next}
						client={undefined}
						lineItemImages={undefined}
					/>
				),
			),
		);
	render(props);
	const form = host.querySelector("form");
	if (!form) throw new Error("checkout form not rendered");
	const submit = () =>
		act(() => {
			form.dispatchEvent(
				new Event("submit", { bubbles: true, cancelable: true }),
			);
		});
	return { host, form, submit, rerender: render };
}

const filled = {
	defaultEmail: "ada@example.com",
	defaultFirstName: "Ada",
	defaultLastName: "Lovelace",
};

afterEach(() => {
	act(() => root?.unmount());
	root = null;
	document.body.innerHTML = "";
});

describe("Checkout network field", () => {
	it("leaves out the network field when the method has one network", () => {
		const { host } = renderCheckout();
		expect(host.querySelector('[role="combobox"]')).toBeNull();
		expect(host.textContent).not.toContain(CHECKOUT_DEFAULTS.networkLabel);
	});

	it("names each network once when the method has several", () => {
		const { host } = renderCheckout({
			paymentMethods: [
				{
					id: "mobile-money",
					kind: "mobile-money",
					label: "Mobile money",
					networks: [
						{ id: "mpesa", label: "M-Pesa", logo: <svg aria-label="M-Pesa" /> },
						{ id: "t-kash", label: "T-Kash" },
					],
				},
			],
		});
		const trigger = host.querySelector('[role="combobox"]');
		expect(trigger?.textContent).toBe("M-Pesa");
		expect(
			trigger?.querySelector(".senly-checkout__select-value svg"),
		).toBeNull();
	});
});

describe("Checkout phone rule for M-Pesa", () => {
	it.each(["0712", "+15551234567"])(
		"rejects %s with the Kenyan-number message on the phone field",
		(phone) => {
			const onPay = vi.fn();
			const { host, submit } = renderCheckout({
				...filled,
				defaultPhoneNumber: phone,
				onPay,
			});
			submit();
			const input = host.querySelector<HTMLInputElement>(
				'input[autocomplete="tel"]',
			);
			expect(input?.getAttribute("aria-invalid")).toBe("true");
			const describedBy = input?.getAttribute("aria-describedby");
			expect(
				describedBy && document.getElementById(describedBy)?.textContent,
			).toBe(CHECKOUT_DEFAULTS.kenyanPhoneMessage);
			expect(onPay).not.toHaveBeenCalled();
		},
	);

	it("pays with the number as +254 followed by 9 digits", () => {
		const onPay = vi.fn();
		const { submit } = renderCheckout({
			...filled,
			defaultPhoneNumber: "0712 345 678",
			onPay,
		});
		submit();
		expect(onPay).toHaveBeenCalledTimes(1);
		expect(onPay.mock.calls[0]?.[0].phoneNumber).toBe("+254712345678");
	});
});

describe("Checkout invalid submit", () => {
	it("moves focus from Pay to the first invalid field", () => {
		const { host, submit } = renderCheckout();
		host.querySelector<HTMLButtonElement>('button[type="submit"]')?.focus();
		submit();
		const email = host.querySelector('input[type="email"]');
		expect(email).not.toBeNull();
		expect(document.activeElement).toBe(email);
	});

	it("hides the previous attempt's failure once a new submit shows field errors", () => {
		const { host, submit } = renderCheckout({
			status: "failed",
			error: "Payment cancelled.",
			onRetry: () => {},
		});
		expect(host.querySelector('[role="alert"]')?.textContent).toBe(
			"Payment cancelled.",
		);
		submit();
		expect(host.querySelector(".senly-checkout__field-error")).not.toBeNull();
		expect(host.querySelector('[role="alert"]')?.textContent).toBe("");
		const failure = host.querySelector(".senly-checkout__failed");
		expect(
			failure?.closest(".senly-checkout__collapse")?.hasAttribute("data-open"),
		).toBe(false);
	});

	it("clears field errors when the buyer chooses Try again", () => {
		const onRetry = vi.fn();
		const { host, submit, rerender } = renderCheckout({ onRetry });
		submit();
		expect(host.querySelector(".senly-checkout__field-error")).not.toBeNull();
		rerender({ onRetry, status: "failed", error: "Payment cancelled." });
		act(() => {
			host.querySelector<HTMLButtonElement>(".senly-checkout__retry")?.click();
		});
		expect(onRetry).toHaveBeenCalledTimes(1);
		expect(host.querySelector(".senly-checkout__field-error")).toBeNull();
		expect(host.querySelector('[aria-invalid="true"]')).toBeNull();
	});
});

describe("Checkout payment flow", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	const editable = (host: HTMLElement) =>
		[
			...host.querySelectorAll<HTMLInputElement>(
				'.senly-checkout__input, input[type="radio"]',
			),
		].map((input) => !input.disabled);

	it("keeps every field read-only from processing until the host resets", () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const { host, rerender } = renderCheckout(filled);
		expect(editable(host).every(Boolean)).toBe(true);
		rerender({ ...filled, status: "processing" });
		expect(editable(host).some(Boolean)).toBe(false);
		rerender({ ...filled, status: "succeeded" });
		expect(editable(host).some(Boolean)).toBe(false);
		act(() => vi.advanceTimersByTime(CHECKOUT_RECEIPT_DELAY_MS));
		expect(editable(host).some(Boolean)).toBe(false);
		rerender({ ...filled, status: "idle" });
		expect(editable(host).every(Boolean)).toBe(true);
	});

	it("shows the receipt after the delay and unmounts it after the fade-out", () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const { host, form, rerender } = renderCheckout({
			...filled,
			status: "processing",
		});
		rerender({ ...filled, status: "succeeded" });
		act(() => vi.advanceTimersByTime(CHECKOUT_RECEIPT_DELAY_MS - 1));
		expect(host.querySelector(".senly-checkout__success")).toBeNull();
		act(() => vi.advanceTimersByTime(1));
		expect(form.hasAttribute("inert")).toBe(true);
		expect(
			host.querySelector(".senly-checkout__success")?.hasAttribute("inert"),
		).toBe(false);
		rerender({ ...filled, status: "idle" });
		expect(form.hasAttribute("inert")).toBe(false);
		expect(
			host
				.querySelector(".senly-checkout__success")
				?.getAttribute("data-hidden"),
		).toBe("");
		act(() => vi.advanceTimersByTime(CHECKOUT_RECEIPT_EXIT_MS));
		expect(host.querySelector(".senly-checkout__success")).toBeNull();
	});

	it("ignores a bare status='succeeded' prop when a client store drives Checkout", () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const client = createCheckoutClient({
			initialPaymentOptions: {
				currency: "KES",
				options: [
					{
						type: "mobile_money",
						currency: "KES",
						networks: [
							{ id: "mpesa", name: "M-Pesa", payWithReference: false },
						],
					},
				],
			},
			transport: {
				paymentOptions: async () => ({ currency: "KES", options: [] }),
				switchCurrency: async () => {},
				pay: async () => ({ nextAction: { type: "approve_on_phone" } }),
				attempt: async () => null,
				reportTransaction: async () => {},
			},
		});
		const { host, rerender } = renderCheckout({
			...filled,
			client,
			status: "succeeded",
		});
		act(() => vi.advanceTimersByTime(CHECKOUT_RECEIPT_DELAY_MS));
		expect(
			host.querySelector(".senly-checkout")?.getAttribute("data-status"),
		).toBe("idle");
		expect(host.querySelector(".senly-checkout__success")).toBeNull();
		rerender({ ...filled, client, status: "idle" });
		rerender({ ...filled, client, status: "succeeded" });
		act(() => vi.advanceTimersByTime(CHECKOUT_RECEIPT_DELAY_MS));
		expect(
			host.querySelector(".senly-checkout")?.getAttribute("data-status"),
		).toBe("idle");
		expect(host.querySelector(".senly-checkout__success")).toBeNull();
		client.destroy();
	});

	it("renders only saved methods when a client returns empty options, without falling back to default M-PESA", () => {
		const client = createCheckoutClient({
			initialPaymentOptions: { currency: "KES", options: [] },
			transport: {
				paymentOptions: async () => ({ currency: "KES", options: [] }),
				switchCurrency: async () => {},
				pay: async () => ({ nextAction: { type: "approve_on_phone" } }),
				attempt: async () => null,
				reportTransaction: async () => {},
			},
		});
		const { host } = renderCheckout({
			...filled,
			client,
			paymentMethods: undefined,
			savedMethods: [
				{ id: "pm_saved_only", label: "M-Pesa", detail: "+254 •••• 678" },
			],
		});
		const radios = [
			...host.querySelectorAll<HTMLInputElement>(
				'.senly-checkout__methods input[type="radio"]',
			),
		];
		expect(radios.map((radio) => radio.value)).toEqual(["pm_saved_only"]);
		client.destroy();
	});
});
