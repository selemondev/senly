import {
	CHECKOUT_RECEIPT_DELAY_MS,
	CHECKOUT_RECEIPT_EXIT_MS,
	type CheckoutPayment,
} from "@senly/billing-core";
import {
	Checkout as ReactCheckout,
	type CheckoutProps as ReactCheckoutProps,
} from "@senly/react";
import { fireEvent, render, screen, within } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { tick } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

import Checkout from "../../src/components/checkout/Checkout.svelte";
import { DEFAULT_NETWORKS } from "../../src/components/checkout/index.js";
import type { CheckoutProps } from "../../src/components/checkout/types.js";
import { expectNoAxeViolations } from "../a11y";
import BindFixture from "./bind-fixture.svelte";
import { renderReact, renderSvelte, serialise } from "./parity.js";

const base = {
	merchant: { name: "Acme" },
	product: { name: "Pro plan", description: "Everything you need" },
	price: 1200,
	total: 1200,
	format: { style: "currency", currency: "KES" } as const,
	locales: "en-KE",
} satisfies CheckoutProps;

async function expectParity(
	props: CheckoutProps & Omit<ReactCheckoutProps, "className">,
) {
	const { class: svelteClass, ...shared } = props;
	const react = await renderReact(
		createElement(ReactCheckout, { ...shared, className: svelteClass }),
	);
	const reactTree = serialise(react);
	await expectNoAxeViolations(react);
	react.remove();
	const svelte = await renderSvelte(Checkout, props);
	expect(serialise(svelte)).toBe(reactTree);
	await expectNoAxeViolations(svelte);
}

describe("Checkout parity with @senly/react", () => {
	it("matches the default payment form with a discount entry", async () => {
		await expectParity({
			...base,
			onApplyDiscount: () => {},
			summary: [
				{ label: "Subtotal", value: 1200 },
				{ label: "Total", value: 1200, emphasis: true },
			],
		});
	});

	it("matches a subscription with every optional section filled", async () => {
		await expectParity({
			...base,
			mode: "subscription",
			class: "consumer",
			onBack: () => {},
			merchant: { name: "Acme", logo: "A" },
			priceNote: "per month",
			items: [
				{
					name: "Seats",
					description: "Team",
					quantity: 3,
					amount: 900,
					image: "img",
				},
				{ name: "Support", amount: "Free" },
				{ name: "Storage", quantity: 2, amount: 300 },
			],
			summary: [
				{ label: "Subtotal", value: 1200 },
				{ label: "VAT", value: "Included" },
				{ label: "Total", value: 1000, emphasis: true },
				{ label: "Due later", value: 0 },
			],
			features: ["Unlimited projects", "Priority support"],
			discount: { code: "SAVE20", amount: -200, label: "20% off" },
			onApplyDiscount: () => {},
			onRemoveDiscount: () => {},
			notice: {
				title: "Trial ends soon",
				description: "You will be charged after 14 days.",
				action: { label: "Learn more", href: "/terms" },
			},
			allowBusiness: true,
			defaultEmail: "ada@example.com",
			defaultPhoneNumber: "0712 345 678",
			terms: "Custom terms",
			footer: "Custom footer",
		});
	});

	it("matches the processing state", async () => {
		await expectParity({
			...base,
			status: "processing",
			phoneNumber: "0712345678",
			discount: { code: "SAVE", amount: -100 },
		});
	});

	it("matches the failed state with a retry", async () => {
		await expectParity({
			...base,
			status: "failed",
			error: "Declined",
			onRetry: () => {},
		});
		await expectParity({ ...base, status: "failed" });
	});

	it("matches a checkout mounted at succeeded", async () => {
		await expectParity({
			...base,
			status: "succeeded",
			successDescription: "A receipt is on its way.",
			reference: "TX-1",
			paymentMethodLabel: "M-Pesa",
		});
	});

	it("matches an applying discount with an error", async () => {
		await expectParity({
			...base,
			onApplyDiscount: () => {},
			discountOpen: true,
			discountCode: "BAD",
			discountStatus: "applying",
			discountError: "That code is not valid.",
		});
	});

	it("matches custom payment methods", async () => {
		await expectParity({
			...base,
			paymentMethods: [
				{ id: "card", kind: "mobile-money", label: "Card", icon: "C" },
				{
					id: "momo",
					kind: "mobile-money",
					label: "Mobile",
					networks: [
						{ id: "a", label: "A" },
						{ id: "b", label: "B", logo: "B" },
					],
				},
			],
			paymentMethod: "momo",
			network: "b",
		});
	});
});

describe("Checkout behaviour", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	function fill(label: RegExp | string, value: string) {
		fireEvent.input(screen.getByLabelText(label), { target: { value } });
	}

	it("validates the contact and phone fields before paying", async () => {
		const onPay = vi.fn();
		const onEmailChange = vi.fn();
		render(Checkout, { ...base, onPay, onEmailChange });

		await fireEvent.click(screen.getByRole("button", { name: /^Pay/ }));

		const email = screen.getByLabelText("Email");
		expect(onPay).not.toHaveBeenCalled();
		expect(email.getAttribute("aria-invalid")).toBe("true");
		expect(screen.getByText("Enter your email.").id).toBe(
			email.getAttribute("aria-describedby"),
		);
		expect(screen.getByText("Enter your first name.")).toBeTruthy();
		expect(screen.getByText("Enter your last name.")).toBeTruthy();
		expect(screen.getByText("Enter your phone number.")).toBeTruthy();

		fill("Email", "ada");
		await tick();
		expect(onEmailChange).toHaveBeenLastCalledWith("ada");
		expect(email.hasAttribute("aria-invalid")).toBe(false);
		expect(screen.queryByText("Enter your email.")).toBeNull();

		await fireEvent.click(screen.getByRole("button", { name: /^Pay/ }));
		expect(screen.getByText("Enter a valid email address.")).toBeTruthy();
	});

	it("sends the payment with the selected method and network", async () => {
		const onPay = vi.fn<(payment: CheckoutPayment) => void>();
		render(Checkout, {
			...base,
			onPay,
			allowBusiness: true,
			defaultNetwork: "mpesa",
		});

		fill("Email", " ada@example.com ");
		fill("First name", "Ada");
		fill("Last name", "Lovelace");
		fill("Phone number", "0712 345 678");
		await fireEvent.click(
			screen.getByLabelText("I'm purchasing as a business"),
		);
		await fireEvent.click(screen.getByRole("button", { name: /^Pay/ }));

		expect(onPay).toHaveBeenCalledTimes(1);
		expect(onPay.mock.calls[0]![0]).toMatchObject({
			firstName: "Ada",
			lastName: "Lovelace",
			phoneNumber: "+254712345678",
			business: true,
			paymentMethod: "mobile-money",
			network: "mpesa",
		});
	});

	it("does not submit again while processing", async () => {
		const onPay = vi.fn();
		render(Checkout, { ...base, onPay, status: "processing" });
		const pay = screen.getByRole("button", { name: /Processing|Pay/ });
		expect(pay.getAttribute("aria-disabled")).toBe("true");
		await fireEvent.submit(pay.closest("form")!);
		expect(onPay).not.toHaveBeenCalled();
	});

	it("selects a payment method through its radio", async () => {
		const onPaymentMethodChange = vi.fn();
		render(Checkout, {
			...base,
			onPaymentMethodChange,
			paymentMethods: [
				{ id: "one", kind: "mobile-money", label: "One" },
				{ id: "two", kind: "mobile-money", label: "Two" },
			],
		});
		await fireEvent.click(screen.getByLabelText("Two"));
		expect(onPaymentMethodChange).toHaveBeenCalledWith("two");
		const selected = document.querySelector("[data-selected]");
		expect(selected?.textContent).toContain("Two");
	});

	it("changes the network through the select and shows only its name in the trigger", async () => {
		const onNetworkChange = vi.fn();
		render(Checkout, {
			...base,
			onNetworkChange,
			paymentMethods: [
				{
					id: "phone",
					kind: "mobile-money",
					label: "Mobile money",
					networks: [...DEFAULT_NETWORKS, { id: "t-kash", label: "T-Kash" }],
				},
			],
		});
		const trigger = screen.getByRole("combobox", { name: "Network" });
		expect(trigger.textContent).toBe("M-Pesa");
		expect(
			trigger.querySelector(".senly-checkout__select-value svg"),
		).toBeNull();

		await userEvent.click(trigger);
		await userEvent.click(
			await screen.findByRole("option", { name: "T-Kash" }),
		);

		expect(onNetworkChange).toHaveBeenCalledWith("t-kash");
		expect(trigger.textContent).toBe("T-Kash");
	});

	it("leaves out the network field when the method has one network", () => {
		render(Checkout, {
			...base,
			paymentMethods: [
				{
					id: "phone",
					kind: "mobile-money",
					label: "Mobile money",
					networks: DEFAULT_NETWORKS,
				},
			],
		});
		expect(screen.queryByRole("combobox", { name: "Network" })).toBeNull();
	});

	it("opens the discount field, applies on Enter and closes on Escape", async () => {
		const onApplyDiscount = vi.fn();
		const onDiscountOpenChange = vi.fn();
		render(Checkout, { ...base, onApplyDiscount, onDiscountOpenChange });

		const toggle = screen.getByRole("button", { name: "Add discount code" });
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
		await fireEvent.click(toggle);
		expect(onDiscountOpenChange).toHaveBeenLastCalledWith(true);
		expect(toggle.getAttribute("aria-expanded")).toBe("true");

		const input = screen.getByLabelText("Discount code");
		const apply = screen.getByRole<HTMLButtonElement>("button", {
			name: "Apply",
		});
		expect(apply.disabled).toBe(true);
		fill("Discount code", "  SAVE20 ");
		await tick();
		expect(apply.disabled).toBe(false);
		await fireEvent.keyDown(input, { key: "Enter" });
		expect(onApplyDiscount).toHaveBeenCalledWith("SAVE20");

		await fireEvent.keyDown(input, { key: "Escape" });
		expect(onDiscountOpenChange).toHaveBeenLastCalledWith(false);
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
	});

	it("announces an applied and a removed discount and clears the code", async () => {
		const onRemoveDiscount = vi.fn();
		const onDiscountCodeChange = vi.fn();
		const { rerender } = render(Checkout, {
			...base,
			onApplyDiscount: () => {},
			onRemoveDiscount,
			onDiscountCodeChange,
			defaultDiscountCode: "SAVE20",
			discountOpen: true,
		});
		const status = () =>
			document.querySelector(".senly-checkout__discount [role=status]");
		expect(status()?.textContent).toBe("");

		await rerender({ discount: { code: "SAVE20", amount: -200 } });
		expect(status()?.textContent).toBe("Discount applied");
		expect(onDiscountCodeChange).toHaveBeenLastCalledWith("");
		expect(
			document.querySelector(".senly-checkout__chip-code")?.textContent,
		).toBe("SAVE20");

		await fireEvent.click(
			screen.getByRole("button", { name: "Remove discount SAVE20" }),
		);
		expect(onRemoveDiscount).toHaveBeenCalledTimes(1);

		await rerender({ discount: undefined });
		expect(status()?.textContent).toBe("Discount removed");
		expect(
			document.querySelector(".senly-checkout__chip-code")?.textContent,
		).toBe("SAVE20");
	});

	it("reports the field closing once when a code applies with focus in the field", async () => {
		const onDiscountOpenChange = vi.fn();
		const { rerender } = render(Checkout, {
			...base,
			onApplyDiscount: () => {},
			onRemoveDiscount: () => {},
			onDiscountOpenChange,
			defaultDiscountCode: "SAVE10",
		});
		await fireEvent.click(
			screen.getByRole("button", { name: "Add discount code" }),
		);
		document
			.querySelector<HTMLInputElement>(".senly-checkout__input--discount")!
			.focus();
		await rerender({ discount: { code: "SAVE10", amount: -100 } });
		await tick();
		expect(document.activeElement).toBe(
			screen.getByRole("button", { name: "Remove discount SAVE10" }),
		);
		expect(onDiscountOpenChange.mock.calls).toEqual([[true], [false]]);
	});

	it("keeps the last discount error while its row collapses", async () => {
		const { rerender } = render(Checkout, {
			...base,
			onApplyDiscount: () => {},
			discountOpen: true,
			discountError: "Expired",
		});
		const row = () => document.querySelector(".senly-checkout__discount-error");
		expect(row()?.textContent).toBe("Expired");
		await rerender({ discountError: undefined });
		expect(row()?.textContent).toBe("Expired");
		expect(
			row()?.closest(".senly-checkout__collapse")?.hasAttribute("data-open"),
		).toBe(false);
	});

	it("shows the receipt after the pay animation and fades it out on reset", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const onContinue = vi.fn();
		const { rerender } = render(Checkout, {
			...base,
			onContinue,
			status: "processing",
		});
		const form = document.querySelector("form")!;

		await rerender({ status: "succeeded" });
		expect(document.querySelector(".senly-checkout__success")).toBeNull();
		vi.advanceTimersByTime(CHECKOUT_RECEIPT_DELAY_MS);
		await tick();

		const success = document.querySelector(".senly-checkout__success")!;
		expect(success.hasAttribute("inert")).toBe(false);
		expect(form.hasAttribute("inert")).toBe(true);
		expect(form.getAttribute("aria-hidden")).toBe("true");
		expect(
			screen.getByRole("heading", { name: "Payment successful" }),
		).toBeTruthy();
		await fireEvent.click(screen.getByRole("button", { name: "Continue" }));
		expect(onContinue).toHaveBeenCalledTimes(1);

		await rerender({ status: "idle" });
		expect(success.isConnected).toBe(true);
		expect(success.getAttribute("data-hidden")).toBe("");
		expect(form.hasAttribute("inert")).toBe(false);
		vi.advanceTimersByTime(CHECKOUT_RECEIPT_EXIT_MS);
		await tick();
		expect(document.querySelector(".senly-checkout__success")).toBeNull();
	});

	it("shows the PIN hint and a countdown while the phone prompt waits", () => {
		vi.useFakeTimers();
		render(Checkout, {
			...base,
			status: "processing",
			phoneNumber: "0712345678",
			promptExpiresAt: new Date(Date.now() + 120_000).toISOString(),
		});
		expect(
			document.querySelector(".senly-checkout__approve-hint")?.textContent,
		).toMatch(/PIN on the phone prompt/);
		expect(
			document.querySelector(".senly-checkout__approve-time")?.textContent,
		).toBe("Time left to approve: 2:00");
	});

	it("reports what the customer paid with at submit time", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const { rerender } = render(Checkout, {
			...base,
			defaultEmail: "ada@example.com",
			defaultFirstName: "Ada",
			defaultLastName: "Lovelace",
			defaultPhoneNumber: "0712345678",
			defaultNetwork: "mpesa",
		});
		await fireEvent.click(screen.getByRole("button", { name: /^Pay/ }));
		await rerender({ status: "succeeded" });
		vi.advanceTimersByTime(CHECKOUT_RECEIPT_DELAY_MS);
		await tick();
		const details = [
			...document.querySelectorAll(".senly-checkout__detail"),
		].map((detail) => detail.textContent);
		expect(details).toContain("Paid withM-Pesa");
	});

	it("collapses the failure row on retry and keeps its text", async () => {
		const onRetry = vi.fn();
		const { rerender } = render(Checkout, {
			...base,
			status: "failed",
			error: "No funds",
			onRetry,
		});
		await fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		expect(onRetry).toHaveBeenCalledTimes(1);
		expect(screen.getByRole("alert", { hidden: true }).textContent).not.toBe(
			"",
		);

		await rerender({ status: "processing" });
		const failed = document.querySelector(".senly-checkout__failed")!;
		expect(
			failed.closest(".senly-checkout__collapse")?.hasAttribute("data-open"),
		).toBe(false);
		expect(failed.textContent).toContain("No funds");
	});

	it("moves focus from Pay to the first invalid field on an invalid submit", async () => {
		render(Checkout, base);
		const pay = screen.getByRole("button", { name: /^Pay/ });
		pay.focus();
		await fireEvent.submit(pay.closest("form")!);
		await tick();
		expect(document.activeElement).toBe(screen.getByLabelText("Email"));
	});

	it("hides the previous attempt's failure once a new submit shows field errors", async () => {
		render(Checkout, {
			...base,
			status: "failed",
			error: "Payment cancelled.",
			onRetry: () => {},
		});
		const alert = document.querySelector('form [role="alert"]');
		expect(alert?.textContent).toBe("Payment cancelled.");
		await fireEvent.submit(document.querySelector("form")!);
		expect(screen.getByText("Enter your email.")).toBeTruthy();
		expect(alert?.textContent).toBe("");
		expect(
			document
				.querySelector(".senly-checkout__failed")
				?.closest(".senly-checkout__collapse")
				?.hasAttribute("data-open"),
		).toBe(false);
	});

	it("clears field errors when the buyer chooses Try again", async () => {
		const onRetry = vi.fn();
		const { rerender } = render(Checkout, { ...base, onRetry });
		await fireEvent.submit(document.querySelector("form")!);
		expect(screen.getByText("Enter your email.")).toBeTruthy();
		await rerender({ status: "failed", error: "Payment cancelled." });
		await fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		expect(onRetry).toHaveBeenCalledTimes(1);
		expect(document.querySelector(".senly-checkout__field-error")).toBeNull();
		expect(document.querySelector('[aria-invalid="true"]')).toBeNull();
	});
});

describe("bindable props", () => {
	it("writes field values and the discount panel state back to the host", async () => {
		render(BindFixture);
		const bound = screen.getByTestId("bound");

		await fireEvent.input(screen.getAllByLabelText("Email")[0]!, {
			target: { value: "ada@example.com" },
		});
		await fireEvent.click(
			screen.getByRole("button", { name: "Add discount code" }),
		);
		await fireEvent.input(
			document.querySelector(".senly-prepaid-credits__input--boxed")!,
			{
				target: { value: "0712" },
			},
		);
		expect(bound.textContent).toBe("ada@example.com|true|0712");

		await fireEvent.click(screen.getByRole("button", { name: "Set email" }));
		expect(screen.getAllByLabelText<HTMLInputElement>("Email")[0]?.value).toBe(
			"host@example.com",
		);
	});
});

describe("controlled and uncontrolled pairs", () => {
	const textFields = [
		["email", "defaultEmail", "onEmailChange", "Email"],
		["firstName", "defaultFirstName", "onFirstNameChange", "First name"],
		["lastName", "defaultLastName", "onLastNameChange", "Last name"],
		[
			"phoneNumber",
			"defaultPhoneNumber",
			"onPhoneNumberChange",
			"Phone number",
		],
		[
			"discountCode",
			"defaultDiscountCode",
			"onDiscountCodeChange",
			"Discount code",
		],
	] as const;

	for (const [prop, defaultProp, callback, label] of textFields) {
		it(`starts ${prop} from ${defaultProp} and follows the host's ${prop}`, async () => {
			const onChange = vi.fn();
			const { rerender } = render(Checkout, {
				...base,
				onApplyDiscount: () => {},
				[defaultProp]: "start",
				[callback]: onChange,
			});
			const input = screen.getByLabelText<HTMLInputElement>(label);
			expect(input.value).toBe("start");

			await fireEvent.input(input, { target: { value: "typed" } });
			expect(onChange).toHaveBeenLastCalledWith("typed");

			await rerender({ [prop]: "host" });
			expect(input.value).toBe("host");
			await fireEvent.input(input, { target: { value: "host" } });
			expect(onChange).toHaveBeenCalledTimes(1);
		});
	}

	it("follows a controlled payment method and network", async () => {
		const onPaymentMethodChange = vi.fn();
		const methods = [
			{
				id: "one",
				kind: "mobile-money",
				label: "One",
				networks: [{ id: "x", label: "X" }],
			},
			{
				id: "two",
				kind: "mobile-money",
				label: "Two",
				networks: [
					{ id: "a", label: "Alpha" },
					{ id: "b", label: "Beta" },
				],
			},
		] satisfies CheckoutProps["paymentMethods"];
		const { rerender } = render(Checkout, {
			...base,
			paymentMethods: methods,
			defaultPaymentMethod: "two",
			defaultNetwork: "b",
			onPaymentMethodChange,
		});
		expect(screen.getByLabelText<HTMLInputElement>("Two").checked).toBe(true);
		expect(screen.getByRole("combobox", { name: "Network" }).textContent).toBe(
			"Beta",
		);

		await fireEvent.click(screen.getByLabelText("One"));
		expect(onPaymentMethodChange).toHaveBeenCalledWith("one");

		await rerender({ paymentMethod: "two", network: "a" });
		expect(screen.getByLabelText<HTMLInputElement>("Two").checked).toBe(true);
		const selected = screen
			.getByLabelText("Two")
			.closest<HTMLElement>(".senly-checkout__method")!;
		expect(
			within(selected).getByRole("combobox", { name: "Network" }).textContent,
		).toBe("Alpha");
	});

	it("follows a controlled discountOpen", async () => {
		const onDiscountOpenChange = vi.fn();
		const { rerender } = render(Checkout, {
			...base,
			onApplyDiscount: () => {},
			discountOpen: true,
			onDiscountOpenChange,
		});
		const toggle = screen.getByRole("button", {
			name: "Add discount code",
			hidden: true,
		});
		expect(toggle.getAttribute("aria-expanded")).toBe("true");
		await rerender({ discountOpen: false });
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
		await fireEvent.click(toggle);
		expect(onDiscountOpenChange).toHaveBeenCalledWith(true);
	});
});
