// @vitest-environment happy-dom
import { CHECKOUT_DEFAULTS, type CheckoutPayment } from "@senly/billing-core";
import userEvent from "@testing-library/user-event";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import {
	Checkout,
	type CheckoutPaymentMethod,
} from "../src/components/checkout";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const MOBILE_MONEY: CheckoutPaymentMethod[] = [
	{
		id: "mobile-money",
		kind: "mobile-money",
		label: "Mobile money",
		networks: [
			{ id: "mpesa", label: "M-Pesa" },
			{ id: "airtel", label: "Airtel Money" },
		],
	},
];

let root: Root | null = null;

function renderCheckout() {
	const payments: CheckoutPayment[] = [];
	const host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	act(() =>
		root?.render(
			<Checkout
				merchant={{ name: "Senly Hono" }}
				product={{ name: "Invoice INV-0042" }}
				price="KES 900"
				total="KES 900"
				paymentMethods={MOBILE_MONEY}
				onPay={(payment) => payments.push(payment)}
			/>,
		),
	);
	const user = userEvent.setup();
	const keys = (sequence: string) =>
		act(async () => {
			await user.keyboard(sequence);
		});
	const tab = (shift = false) =>
		keys(shift ? "{Shift>}{Tab}{/Shift}" : "{Tab}");
	return { host, payments, keys, tab };
}

function focusedName() {
	const element = document.activeElement;
	if (element instanceof HTMLInputElement) {
		return element.type === "radio"
			? "Mobile money"
			: element.labels?.[0]?.textContent;
	}
	if (element instanceof HTMLButtonElement)
		return element.className.includes("pay")
			? "Pay"
			: element.getAttribute("aria-labelledby")
				? document.getElementById(element.getAttribute("aria-labelledby") ?? "")
						?.textContent
				: element.textContent;
	return element?.tagName;
}

afterEach(() => {
	act(() => root?.unmount());
	root = null;
	document.body.innerHTML = "";
});

describe("Checkout with the keyboard only", () => {
	it("reaches every control in reading order with Tab and back with Shift+Tab", async () => {
		const { tab } = renderCheckout();
		const order: Array<string | null | undefined> = [];
		for (let step = 0; step < 6; step += 1) {
			await tab();
			order.push(focusedName());
		}

		expect(order).toEqual([
			CHECKOUT_DEFAULTS.emailLabel,
			CHECKOUT_DEFAULTS.firstNameLabel,
			CHECKOUT_DEFAULTS.lastNameLabel,
			"Mobile money",
			CHECKOUT_DEFAULTS.networkLabel,
			CHECKOUT_DEFAULTS.phoneLabel,
		]);
		await tab();
		expect(focusedName()).toBe("Pay");
		await tab(true);
		expect(focusedName()).toBe(CHECKOUT_DEFAULTS.phoneLabel);
	});

	it("completes a KES 900 payment by typing into each field and pressing Enter on Pay", async () => {
		const { keys, tab, payments } = renderCheckout();
		await tab();
		await keys("ada@example.com");
		await tab();
		await keys("Ada");
		await tab();
		await keys("Lovelace");
		await tab();
		await tab();
		await tab();
		expect(focusedName()).toBe(CHECKOUT_DEFAULTS.phoneLabel);
		await keys("0712 345 678");
		await tab();
		expect(focusedName()).toBe("Pay");
		await keys("{Enter}");

		expect(payments).toHaveLength(1);
		expect(payments[0]).toMatchObject({
			email: "ada@example.com",
			firstName: "Ada",
			lastName: "Lovelace",
			phoneNumber: "+254712345678",
			network: "mpesa",
		});
	});

	it("submits with Enter from the phone field and with Space on Pay", async () => {
		const { keys, tab, payments } = renderCheckout();
		await tab();
		await keys("ada@example.com");
		await tab();
		await keys("Ada");
		await tab();
		await keys("Lovelace");
		await tab();
		await tab();
		await tab();
		await keys("0712345678{Enter}");
		expect(payments).toHaveLength(1);
		await tab();
		await keys(" ");
		expect(payments).toHaveLength(2);
	});

	it("picks another network with the arrow keys and Enter on the network field", async () => {
		const { keys, tab, payments } = renderCheckout();
		await tab();
		await keys("ada@example.com");
		await tab();
		await keys("Ada");
		await tab();
		await keys("Lovelace");
		await tab();
		await tab();
		expect(focusedName()).toBe(CHECKOUT_DEFAULTS.networkLabel);
		await keys("{Enter}");
		await keys("{ArrowDown}");
		await keys("{Enter}");
		await tab();
		await keys("0733123456");
		await keys("{Enter}");

		expect(payments).toHaveLength(1);
		expect(payments[0]).toMatchObject({ network: "airtel" });
	});

	it("lands on the first invalid field after Enter on Pay with an empty form and shows its message", async () => {
		const { host, keys, tab, payments } = renderCheckout();
		for (let step = 0; step < 7; step += 1) await tab();
		expect(focusedName()).toBe("Pay");
		await keys("{Enter}");

		expect(payments).toHaveLength(0);
		expect(focusedName()).toBe(CHECKOUT_DEFAULTS.emailLabel);
		const email = host.querySelector<HTMLInputElement>('input[type="email"]');
		expect(email?.getAttribute("aria-invalid")).toBe("true");
		const message = document.getElementById(
			email?.getAttribute("aria-describedby") ?? "",
		);
		expect(message?.textContent).toBe(CHECKOUT_DEFAULTS.emailRequiredMessage);
	});
});
