// @vitest-environment happy-dom
import { createCheckoutClient } from "@senly/billing-core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CustomerPortal } from "../src/components/customer-portal";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | null = null;

afterEach(() => {
	act(() => root?.unmount());
	root = null;
	document.body.innerHTML = "";
});

describe("CustomerPortal balances and invoiceCheckout", () => {
	it("shows one balance line per currency and pays an invoice with a saved method as the first row via client.pay", async () => {
		const pay = vi.fn(async () => ({
			nextAction: { type: "approve_on_phone" as const },
		}));
		const destroySpies: Array<ReturnType<typeof vi.spyOn>> = [];
		const invoiceCheckout = vi.fn(async () => {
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
					pay,
					attempt: async () => null,
					reportTransaction: async () => {},
				},
			});
			destroySpies.push(vi.spyOn(client, "destroy"));
			return client;
		});

		const host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);

		act(() => {
			root?.render(
				<CustomerPortal
					customer={{ name: "Amina Wanjiru", email: "amina@example.test" }}
					balances={{ KES: 150_000, USD: 2_500 }}
					paymentMethods={[
						{
							id: "pm_saved_1",
							label: "M-Pesa",
							detail: "+254 •••• 678",
							isDefault: true,
						},
					]}
					invoices={[
						{
							id: "in_open_1",
							number: "INV-001",
							date: "1 Nov",
							amount: "KES 1,500.00",
							status: "open",
						},
					]}
					invoiceCheckout={invoiceCheckout}
				/>,
			);
		});

		const balanceRows = [
			...host.querySelectorAll(".senly-customer-portal__balance-row"),
		].map((row) => ({
			currency: row.querySelector(".senly-customer-portal__balance-currency")
				?.textContent,
			amount: row.querySelector(".senly-customer-portal__balance-amount")
				?.textContent,
		}));
		expect(balanceRows).toEqual([
			{ currency: "KES", amount: "KES 1,500.00" },
			{ currency: "USD", amount: "USD 25.00" },
		]);

		const payButton = host.querySelector<HTMLButtonElement>(
			'[aria-label="Pay now, invoice INV-001"]',
		);
		expect(payButton).not.toBeNull();

		await act(async () => {
			payButton?.click();
			await Promise.resolve();
		});

		expect(invoiceCheckout).toHaveBeenCalledWith("in_open_1");
		const methodRadios = [
			...host.querySelectorAll<HTMLInputElement>(
				'.senly-checkout__methods input[type="radio"]',
			),
		];
		expect(methodRadios[0]?.value).toBe("pm_saved_1");
		expect(methodRadios[0]?.checked).toBe(true);

		const form = host.querySelector(".senly-checkout form");
		expect(form).not.toBeNull();
		await act(async () => {
			form?.dispatchEvent(
				new Event("submit", { bubbles: true, cancelable: true }),
			);
			await Promise.resolve();
		});

		expect(pay).toHaveBeenCalledTimes(1);
		expect(pay).toHaveBeenCalledWith(
			expect.objectContaining({
				selection: { id: "pm_saved_1" },
			}),
			expect.any(AbortSignal),
		);

		const close = host.querySelector<HTMLButtonElement>(
			'[aria-label="Close checkout"]',
		);
		expect(close).not.toBeNull();
		act(() => close?.click());
		expect(destroySpies[0]).toHaveBeenCalledTimes(1);
	});
});
