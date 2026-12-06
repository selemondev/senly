// @vitest-environment happy-dom
import {
	createCheckoutClient,
	type CustomerPortalClient,
	type CustomerPortalClientSnapshot,
	type CustomerPortalData,
	defaultCustomerPortalLabels,
} from "@senly/billing-core";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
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
							networks: [{ id: "mpesa", name: "M-Pesa" }],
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

function fakePortalClient(initial: CustomerPortalClientSnapshot) {
	let snapshot = initial;
	const listeners = new Set<() => void>();
	const client: CustomerPortalClient = {
		getSnapshot: () => snapshot,
		subscribe: (listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		refresh: vi.fn(async () => {}),
		invoicePdfUrl: (id) => `https://api.example.test/invoices/${id}.pdf`,
		invoiceCheckout: vi.fn(async () =>
			createCheckoutClient({
				transport: {
					paymentOptions: async () => ({ currency: "KES", options: [] }),
					switchCurrency: async () => {},
					pay: async () => ({ nextAction: { type: "approve_on_phone" } }),
					attempt: async () => null,
					reportTransaction: async () => {},
				},
			}),
		),
		cancelSubscription: vi.fn(async () => {}),
		resumeSubscription: vi.fn(async () => {}),
		makeDefaultPaymentMethod: vi.fn(async () => {}),
		destroy: () => listeners.clear(),
	};
	const emit = (next: Partial<CustomerPortalClientSnapshot>) => {
		snapshot = { ...snapshot, ...next };
		for (const listener of listeners) listener();
	};
	return { client, emit };
}

const portalData: CustomerPortalData = {
	customer: { name: "Amina Wanjiru", email: "amina@example.test" },
	subscription: {
		id: "sub_1",
		planName: "Growth",
		status: "active",
		amount: "KES 4,500",
		interval: "month",
		intervalCount: 3,
		cancelAtPeriodEnd: true,
	},
	paymentMethods: [
		{
			id: "pm_1",
			currency: "KES",
			isDefault: true,
			network: { label: "M-Pesa" },
		},
		{
			id: "pm_2",
			currency: "KES",
			network: { label: "Airtel" },
		},
	],
	invoices: [
		{
			id: "in_1",
			number: "INV-0001",
			date: "1 Dec 2026",
			amount: "KES 4,500",
			status: "open",
		},
	],
	balances: [],
};

function renderPortal(node: ReactNode) {
	const host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	act(() => root?.render(node));
	return host;
}

describe("CustomerPortal with a client", () => {
	it("renders the loading state on the server", () => {
		const { client } = fakePortalClient({
			status: "ready",
			data: portalData,
			pending: null,
			actionError: null,
		});
		const html = renderToString(<CustomerPortal client={client} />);
		expect(html).toContain('role="status"');
		expect(html).toContain(defaultCustomerPortalLabels.portalLoadingMessage);
	});

	it("moves from loading to the session data and shows the expired message", () => {
		const { client, emit } = fakePortalClient({
			status: "loading",
			data: null,
			pending: null,
			actionError: null,
		});
		const host = renderPortal(<CustomerPortal client={client} />);
		expect(host.querySelector('[role="status"]')?.textContent).toBe(
			defaultCustomerPortalLabels.portalLoadingMessage,
		);

		act(() => emit({ status: "ready", data: portalData }));
		expect(host.textContent).toContain("Amina Wanjiru");
		expect(host.textContent).toContain("Growth");
		expect(host.textContent).toContain("/ 3 months");

		act(() => emit({ status: "expired" }));
		expect(host.querySelector('[role="status"]')?.textContent).toBe(
			defaultCustomerPortalLabels.portalExpiredMessage,
		);
	});

	it("retries a failed load", () => {
		const { client } = fakePortalClient({
			status: "error",
			data: null,
			pending: null,
			actionError: null,
		});
		const host = renderPortal(<CustomerPortal client={client} />);
		const retry = [...host.querySelectorAll("button")].find(
			(button) =>
				button.textContent === defaultCustomerPortalLabels.portalRetryLabel,
		);
		act(() => retry?.click());
		expect(client.refresh).toHaveBeenCalledOnce();
	});

	it("resumes through the client, marks the action busy and shows its error", () => {
		const { client, emit } = fakePortalClient({
			status: "ready",
			data: portalData,
			pending: null,
			actionError: null,
		});
		const host = renderPortal(<CustomerPortal client={client} />);
		const resume = () =>
			[...host.querySelectorAll("button")].find(
				(button) =>
					button.textContent === defaultCustomerPortalLabels.resumePlan,
			);
		act(() => resume()?.click());
		expect(client.resumeSubscription).toHaveBeenCalledWith("sub_1");

		act(() => emit({ pending: { action: "resume", id: "sub_1" } }));
		expect(resume()?.disabled).toBe(true);
		expect(resume()?.getAttribute("aria-busy")).toBe("true");

		act(() =>
			emit({
				pending: null,
				actionError: "The subscription could not be resumed.",
			}),
		);
		expect(host.querySelector('[role="alert"]')?.textContent).toBe(
			"The subscription could not be resumed.",
		);
	});

	it("uses the host callback over the client default", () => {
		const { client } = fakePortalClient({
			status: "ready",
			data: portalData,
			pending: null,
			actionError: null,
		});
		const onResumeSubscription = vi.fn();
		const host = renderPortal(
			<CustomerPortal
				client={client}
				onResumeSubscription={onResumeSubscription}
			/>,
		);
		act(() =>
			[...host.querySelectorAll("button")]
				.find(
					(button) =>
						button.textContent === defaultCustomerPortalLabels.resumePlan,
				)
				?.click(),
		);
		expect(onResumeSubscription).toHaveBeenCalledOnce();
		expect(client.resumeSubscription).not.toHaveBeenCalled();
	});

	it("pays an open invoice in the inline checkout from the client", async () => {
		const { client } = fakePortalClient({
			status: "ready",
			data: portalData,
			pending: null,
			actionError: null,
		});
		const host = renderPortal(<CustomerPortal client={client} />);
		const pay = host.querySelector<HTMLButtonElement>(
			'button[aria-label*="INV-0001"]:not(.senly-customer-portal__invoice-open)',
		);
		await act(async () => pay?.click());
		expect(client.invoiceCheckout).toHaveBeenCalledWith("in_1");
		expect(
			host
				.querySelector(".senly-customer-portal__drawer")
				?.hasAttribute("data-open"),
		).toBe(true);
	});

	it("keeps the host's div props while loading", () => {
		const { client } = fakePortalClient({
			status: "loading",
			data: null,
			pending: null,
			actionError: null,
		});
		const host = renderPortal(
			<CustomerPortal
				client={client}
				id="billing"
				data-testid="portal"
				aria-label="Billing"
			/>,
		);
		const portal = host.querySelector('[data-slot="customer-portal"]');
		expect(portal?.id).toBe("billing");
		expect(portal?.getAttribute("data-testid")).toBe("portal");
		expect(portal?.getAttribute("aria-label")).toBe("Billing");
	});
});
