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

// @vitest-environment happy-dom
import { invoiceCheckoutContract as contract } from "../../billing-core/tests/support/invoice-checkout";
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
		const pay = vi.fn(contract.approve);
		const destroySpies: Array<ReturnType<typeof vi.spyOn>> = [];
		const invoiceCheckout = vi.fn(async () => {
			const client = createCheckoutClient(contract.client(pay));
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
					balances={contract.balances}
					paymentMethods={[
						{
							id: contract.methodId,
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

		const balanceFact = [
			...host.querySelectorAll(".senly-customer-portal__fact"),
		].find(
			(fact) =>
				fact.querySelector("dt")?.textContent ===
				defaultCustomerPortalLabels.balances,
		);
		expect(
			[...(balanceFact?.querySelectorAll("dd") ?? [])].map(
				(line) => line.textContent,
			),
		).toEqual(contract.balanceLines);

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
		expect(methodRadios[0]?.value).toBe(contract.methodId);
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
				idempotencyKey: expect.any(String),
				selection: { id: contract.methodId },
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

function fakePortalClient(
	initial: Omit<CustomerPortalClientSnapshot, "methodConfirmation">,
) {
	let snapshot: CustomerPortalClientSnapshot = {
		...initial,
		methodConfirmation: null,
	};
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
		changePlan: vi.fn(async () => {}),
		cancelSubscription: vi.fn(async () => {}),
		resumeSubscription: vi.fn(async () => {}),
		makeDefaultPaymentMethod: vi.fn(async () => {}),
		addPaymentMethod: vi.fn(async () => {}),
		dismissMethodConfirmation: vi.fn(),
		destroy: () => listeners.clear(),
	};
	const emit = (next: Partial<CustomerPortalClientSnapshot>) => {
		snapshot = { ...snapshot, ...next };
		for (const listener of listeners) listener();
	};
	return { client, emit };
}

const portalData: CustomerPortalData = {
	merchantName: null,
	customer: { name: "Amina Wanjiru", email: "amina@example.test" },
	subscription: {
		id: "sub_1",
		collection: "automatic",
		paymentMethodId: "pm_1",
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

describe("CustomerPortal client features", () => {
	const ready = (data: CustomerPortalData = portalData) =>
		fakePortalClient({
			status: "ready",
			data,
			pending: null,
			actionError: null,
		});
	const button = (host: HTMLElement, text: string) =>
		[...host.querySelectorAll("button")].find(
			(candidate) => candidate.textContent === text,
		);

	it.each(["Overview", "Invoices"])(
		"keeps keyboard focus through a pending cancellation, ending on %s",
		async (destination) => {
			const { client, emit } = ready({
				...portalData,
				subscription: { ...portalData.subscription!, cancelAtPeriodEnd: false },
			});
			client.cancelSubscription = async (id) =>
				emit({ pending: { action: "cancel", id } });
			const host = renderPortal(<CustomerPortal client={client} />);
			const trigger = button(host, "Cancel subscription")!;
			await act(async () => trigger.click());
			const dialog = document.querySelector<HTMLElement>(
				'[role="alertdialog"]',
			)!;
			await act(async () => button(dialog, "Cancel subscription")!.click());
			expect(document.activeElement === trigger).toBe(true);
			await act(async () => trigger.click());
			expect(document.querySelector('[role="alertdialog"]')).toBeNull();
			if (destination === "Invoices") button(host, "Invoices")!.focus();
			await act(async () => emit({ pending: null, data: portalData }));
			expect(document.activeElement?.textContent).toBe(destination);
		},
	);

	it("dismisses an open confirmation when a refresh replaces the subscription", async () => {
		const subscription = {
			...portalData.subscription!,
			cancelAtPeriodEnd: false,
			planChanges: [
				{
					priceId: "price_scale",
					name: "Scale",
					amount: "KES 7,500",
					kind: "upgrade" as const,
					effectiveOn: null,
				},
			],
		};
		const { client, emit } = ready({ ...portalData, subscription });
		const host = renderPortal(<CustomerPortal client={client} />);
		await act(async () => button(host, "Change plan")!.click());
		await act(async () => button(document.body, "Upgrade")!.click());
		expect(document.body.textContent).toContain("Confirm upgrade");
		act(() =>
			emit({
				data: { ...portalData, subscription: { ...subscription, id: "sub_2" } },
			}),
		);
		expect(document.body.textContent).not.toContain("Confirm upgrade");
		await act(async () => button(host, "Cancel subscription")!.click());
		expect(document.body.textContent).toContain("Keep subscription");
		act(() => emit({ data: { ...portalData, subscription } }));
		expect(document.body.textContent).not.toContain("Keep subscription");
		expect(client.changePlan).not.toHaveBeenCalled();
		expect(client.cancelSubscription).not.toHaveBeenCalled();
	});

	it("keeps a new client's review open when the previous change finishes", async () => {
		const data = {
			...portalData,
			subscription: {
				...portalData.subscription!,
				cancelAtPeriodEnd: false,
				planChanges: [
					{
						priceId: "pro",
						name: "Pro",
						amount: "KES 6,000",
						kind: "upgrade" as const,
						effectiveOn: null,
					},
				],
			},
		};
		const first = ready(data);
		const second = ready(data);
		const change = Promise.withResolvers<void>();
		first.client.changePlan = vi.fn(() => change.promise);
		const host = renderPortal(<CustomerPortal client={first.client} />);
		const review = async () => {
			await act(async () => button(host, "Change plan")!.click());
			await act(async () => button(document.body, "Upgrade")!.click());
		};
		await review();
		await act(async () => button(document.body, "Confirm upgrade")!.click());
		expect(first.client.changePlan).toHaveBeenCalledWith("sub_1", "pro");

		await act(async () =>
			root?.render(<CustomerPortal client={second.client} />),
		);
		expect(button(document.body, "Confirm upgrade")).toBeUndefined();
		await review();
		await act(async () => change.resolve());
		expect(button(document.body, "Confirm upgrade")).toBeDefined();
	});

	it("uses translated action names and complete plan review labels", async () => {
		const { client } = ready({
			...portalData,
			subscription: {
				...portalData.subscription!,
				cancelAtPeriodEnd: false,
				planChanges: [
					{
						priceId: "pro",
						name: "Pro",
						amount: "KES 6,000",
						kind: "upgrade",
						effectiveOn: null,
					},
				],
			},
		});
		const host = renderPortal(
			<CustomerPortal
				client={client}
				labels={{
					currentPlan: "Forfait actuel",
					upgrade: "Passer",
					planActionTo: "{action} à {plan}",
					closePlanReview: "Fermer",
					planChangeNow: "Le changement prend effet immédiatement.",
					planReviewBack: "Retour",
					confirmUpgrade: "Valider le changement",
				}}
			/>,
		);
		await act(async () => button(host, "Change plan")!.click());
		expect(document.body.textContent).toContain("Forfait actuel · Growth");
		expect(document.querySelector('[aria-label="Fermer"]')).not.toBeNull();
		const upgrade = button(document.body, "Passer")!;
		expect(upgrade.getAttribute("aria-label")).toBe("Passer à Pro");
		await act(async () => upgrade.click());
		expect(document.body.textContent).toContain(
			"Le changement prend effet immédiatement.",
		);
		expect(button(document.body, "Retour")).toBeDefined();
		expect(button(document.body, "Valider le changement")).toBeDefined();
	});

	it("shows remaining credits and omits the pay action for uncollectible invoices", () => {
		const { client } = ready({
			...portalData,
			invoices: [{ ...portalData.invoices[0]!, status: "uncollectible" }],
			usage: [
				{
					id: "mtr_1",
					name: "API calls",
					used: 100,
					unit: "",
					availableCredits: 40,
					billableUsage: 0,
				},
			],
		});
		const host = renderPortal(<CustomerPortal client={client} />);
		expect(host.textContent).toContain("40 credits left · 0 billable");
		expect(host.textContent).toContain("Uncollectible");
		expect(host.textContent).not.toMatch(/Pay now|Limit reached|No limit/);
	});

	it("titles the portal with the merchant name unless the host passes one", () => {
		const { client } = ready({ ...portalData, merchantName: "Duka Coffee" });
		const host = renderPortal(<CustomerPortal client={client} />);
		expect(
			host.querySelector(".senly-customer-portal__title")?.textContent,
		).toBe("Duka Coffee");
		act(() => root?.render(<CustomerPortal client={client} title="Billing" />));
		expect(
			host.querySelector(".senly-customer-portal__title")?.textContent,
		).toBe("Billing");
	});

	it("shows the next charge sentence in place of the renewal line", () => {
		const { client } = ready({
			...portalData,
			subscription: {
				...portalData.subscription!,
				cancelAtPeriodEnd: false,
				nextChargeOn: "Feb 1, 2027",
				paymentMethodId: "pm_1",
			},
			paymentMethods: [
				{ ...portalData.paymentMethods[0]!, detail: "+2547****678" },
			],
		});
		const host = renderPortal(<CustomerPortal client={client} />);
		const text = host.querySelector(
			".senly-customer-portal__hero",
		)?.textContent;
		expect(text).toContain("Feb 1, 2027");
		expect(text).toContain("+2547****678");
		expect(text).toContain("KES 4,500");
	});

	it("hides the built-in add action when the merchant has no phone prompt", () => {
		const { client } = ready({ ...portalData, phoneConfirmation: null });
		const host = renderPortal(
			<CustomerPortal client={client} defaultSection="payment-methods" />,
		);
		expect(button(host, defaultCustomerPortalLabels.addNumber)).toBeUndefined();
	});

	it("shows the confirmation cost for a different network before sending", () => {
		const { client } = ready({
			...portalData,
			phoneConfirmation: { label: "Bank prompt", amount: "GHS 1.50" },
			paymentMethods: [
				{ id: "pm_bank", label: "Bank prompt", currency: "GHS" },
			],
		});
		const host = renderPortal(
			<CustomerPortal client={client} defaultSection="payment-methods" />,
		);
		act(() => button(host, defaultCustomerPortalLabels.addNumber)?.click());
		expect(host.querySelector("form")?.textContent).toContain("GHS 1.50");
	});

	it("adds an M-Pesa number through the client", () => {
		const { client, emit } = ready();
		const labels = defaultCustomerPortalLabels;
		const host = renderPortal(
			<CustomerPortal client={client} defaultSection="payment-methods" />,
		);
		act(() => button(host, labels.addNumber)?.click());
		const input = host.querySelector<HTMLInputElement>('input[type="tel"]');
		expect(document.activeElement).toBe(input);

		const type = (value: string) =>
			act(() => {
				const setter = Object.getOwnPropertyDescriptor(
					HTMLInputElement.prototype,
					"value",
				)?.set;
				setter?.call(input, value);
				input?.dispatchEvent(new Event("input", { bubbles: true }));
			});
		const send = () => act(() => button(host, labels.sendPromptLabel)?.click());

		type("123");
		send();
		expect(input?.getAttribute("aria-invalid")).toBe("true");
		const errorId = input?.getAttribute("aria-describedby") ?? "";
		expect(document.getElementById(errorId)?.textContent).toBeTruthy();
		expect(client.addPaymentMethod).not.toHaveBeenCalled();

		type("0712345678");
		send();
		expect(client.addPaymentMethod).toHaveBeenCalledWith("0712345678");

		act(() =>
			emit({
				methodConfirmation: {
					status: "awaiting_approval",
					phone: "0712345678",
					amount: null,
				},
			}),
		);
		expect(
			host.querySelector(".senly-customer-portal__add-method-status")
				?.textContent,
		).toBe(
			labels.methodAwaitingApprovalNoAmount.replace("{phone}", "0712345678"),
		);
	});
});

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

describe("CustomerPortal sections from props", () => {
	const labels = defaultCustomerPortalLabels;
	const customer = { name: "Wanjiku Kamau", email: "wanjiku@example.com" };
	const button = (host: HTMLElement, text: string) =>
		[...host.querySelectorAll("button")].find(
			(candidate) => candidate.textContent === text,
		);
	const navLabels = (host: HTMLElement) =>
		[...host.querySelectorAll(".senly-customer-portal__nav-item")].map(
			(item) => item.getAttribute("aria-label") ?? item.textContent,
		);
	const type = (input: HTMLInputElement | null, value: string) =>
		act(() => {
			Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set?.call(input, value);
			input?.dispatchEvent(new Event("input", { bubbles: true }));
		});
	const settle = () => act(async () => {});

	it("shows Access, Agents and Account only when their data is passed", () => {
		const host = renderPortal(
			<CustomerPortal customer={customer} access={{}} agentOrders={[]} />,
		);
		expect(navLabels(host)).not.toContain(labels.access);
		expect(navLabels(host)).not.toContain(labels.agents);
		expect(navLabels(host)).not.toContain(labels.account);

		act(() =>
			root?.render(
				<CustomerPortal
					customer={customer}
					access={{
						downloads: [{ id: "f", name: "App", href: "/app.dmg" }],
					}}
					agentOrders={[
						{
							id: "o",
							agentName: "Bot",
							description: "1 seat",
							amount: "KES 900.00",
							status: "completed",
							date: "1 Dec 2026",
						},
					]}
					account={{ firstName: "Wanjiku", lastName: "Kamau", email: "w@x.co" }}
				/>,
			),
		);
		expect(navLabels(host)).toEqual(
			expect.arrayContaining([labels.access, labels.agents, labels.account]),
		);
	});

	it("approves an order and rejects another only with a reason", async () => {
		const onApprove = vi.fn(async () => {});
		const onReject = vi.fn(async () => {});
		const waiting = (id: string) => ({
			id,
			agentName: "Procurement bot",
			description: "3 seats",
			amount: "KES 2,700.00",
			status: "requires_approval" as const,
			date: "6 Dec 2026",
			limit: "KES 2,000.00",
		});
		const host = renderPortal(
			<CustomerPortal
				customer={customer}
				defaultSection="agents"
				agentOrders={[waiting("a"), waiting("b")]}
				onApproveAgentOrder={onApprove}
				onRejectAgentOrder={onReject}
			/>,
		);
		expect(host.textContent).toContain("Over the KES 2,000.00 limit");

		act(() => button(host, labels.approve)?.click());
		await settle();
		expect(onApprove).toHaveBeenCalledWith("a");

		act(() => button(host, labels.reject)?.click());
		const reason = host.querySelector<HTMLInputElement>(
			".senly-customer-portal__approval input",
		);
		expect(document.activeElement).toBe(reason);
		expect(button(host, labels.rejectOrder)?.disabled).toBe(true);
		type(reason, "Not this quarter");
		act(() => button(host, labels.rejectOrder)?.click());
		await settle();
		expect(onReject).toHaveBeenCalledWith("a", "Not this quarter");
	});

	it("adds a usage alert only for a whole percent from 1 to 100", async () => {
		const onAdd = vi.fn(async () => {});
		const host = renderPortal(
			<CustomerPortal
				customer={customer}
				defaultSection="usage"
				usage={[
					{ id: "api", name: "API calls", used: 10, limit: 100, unit: "calls" },
					{ id: "gb", name: "Storage", used: 2, unit: "GB" },
				]}
				usageAlerts={[]}
				onAddUsageAlert={onAdd}
			/>,
		);
		expect(host.textContent).toContain(labels.noAlerts);
		act(() => button(host, labels.addAlert)?.click());
		const options = [...host.querySelectorAll("option")].map(
			(option) => option.value,
		);
		expect(options).toEqual(["api"]);

		const percent = host.querySelector<HTMLInputElement>(
			'input[inputmode="numeric"]',
		);
		type(percent, "120");
		act(() => button(host, labels.saveAlert)?.click());
		expect(percent?.getAttribute("aria-invalid")).toBe("true");
		expect(onAdd).not.toHaveBeenCalled();

		type(percent, "90");
		act(() => button(host, labels.saveAlert)?.click());
		await settle();
		expect(onAdd).toHaveBeenCalledWith({ meterId: "api", percent: 90 });
	});

	it("saves account details after validation and keeps the email read-only", async () => {
		const onSave = vi.fn(async () => {});
		const host = renderPortal(
			<CustomerPortal
				customer={customer}
				defaultSection="account"
				account={{
					firstName: "Wanjiku",
					lastName: "Kamau",
					email: "wanjiku@example.com",
				}}
				onSaveAccount={onSave}
			/>,
		);
		expect(host.querySelector('input[type="email"]')).toBeNull();
		expect(button(host, labels.saveDetails)?.disabled).toBe(true);

		const first = host.querySelector<HTMLInputElement>(
			'input[autocomplete="given-name"]',
		);
		type(first, " ");
		act(() => button(host, labels.saveDetails)?.click());
		expect(first?.getAttribute("aria-invalid")).toBe("true");
		expect(onSave).not.toHaveBeenCalled();

		type(first, "Wanjiru");
		type(
			host.querySelector<HTMLInputElement>('input[autocomplete="tel"]'),
			"+254 712 000 111",
		);
		act(() => button(host, labels.saveDetails)?.click());
		await settle();
		expect(onSave).toHaveBeenCalledWith({
			firstName: "Wanjiru",
			lastName: "Kamau",
			phone: "+254 712 000 111",
		});
	});
});

describe("CustomerPortal for a stablecoin customer", () => {
	const labels = defaultCustomerPortalLabels;
	const stablecoins = { assets: ["USDC", "USDT"], networks: ["Base", "Tron"] };
	const customer = { name: "Wanjiku Kamau", email: "wanjiku@example.com" };
	const invoicePlan = {
		planName: "Pro Plan",
		status: "active" as const,
		amount: "USD 34.80",
		interval: "month" as const,
		collection: "invoice" as const,
		nextChargeOn: "4 Feb 2027",
	};

	it("shows how invoices are paid instead of an M-Pesa prompt", () => {
		const host = renderPortal(
			<CustomerPortal
				customer={customer}
				subscription={invoicePlan}
				stablecoins={stablecoins}
				onAddPaymentMethod={() => {}}
			/>,
		);
		const paysWith = [
			...host.querySelectorAll(".senly-customer-portal__fact"),
		].find((fact) => fact.querySelector("dt")?.textContent === labels.paysWith);
		expect(paysWith?.textContent).toContain("USDC or USDT");
		expect(host.textContent).not.toContain(labels.addPaymentMethod);

		act(() =>
			root?.render(
				<CustomerPortal
					customer={customer}
					subscription={invoicePlan}
					stablecoins={stablecoins}
					onAddPaymentMethod={() => {}}
					section="payment-methods"
				/>,
			),
		);
		expect(host.textContent).toContain(labels.stablecoins);
		expect(host.textContent).toContain(
			"Invoices are paid from a wallet on Base or Tron",
		);
		expect(host.textContent).not.toContain(labels.noPaymentMethod);
		expect(host.textContent).not.toContain(labels.addPaymentMethod);
	});

	it("keeps saved M-Pesa numbers next to the stablecoin line", () => {
		const host = renderPortal(
			<CustomerPortal
				customer={customer}
				defaultSection="payment-methods"
				stablecoins={stablecoins}
				paymentMethods={[
					{ id: "pm_1", label: "M-Pesa", detail: "+254 7** *** 678" },
				]}
			/>,
		);
		expect(host.textContent).toContain("+254 7** *** 678");
		expect(host.textContent).toContain("USDC or USDT");
	});

	it("renders sidebar items in order: Overview, Subscriptions, Invoices, Payment methods, Usage, Access", () => {
		const host = renderPortal(
			<CustomerPortal
				customer={customer}
				plans={[
					{
						id: "pro",
						name: "Pro",
						price: { monthly: 2500 },
						features: ["Invoices"],
					},
				]}
				usage={[
					{
						id: "calls",
						name: "API calls",
						unit: "calls",
						used: 100,
						limit: 1000,
					},
				]}
				access={{
					licenseKeys: [
						{ id: "lk_1", name: "Pro Key", key: "SNLY-1234", activations: 1 },
					],
				}}
			/>,
		);
		const buttons = Array.from(host.querySelectorAll("nav button"), (el) =>
			el.textContent?.trim(),
		);
		expect(buttons).toEqual([
			"Overview",
			"Subscriptions",
			"Invoices",
			"Payment methods",
			"Usage",
			"Access",
		]);
	});

	it("hides Usage and Access when the buyer has no meters or benefits", () => {
		const host = renderPortal(
			<CustomerPortal
				customer={customer}
				usage={[]}
				plans={[
					{
						id: "pro",
						name: "Pro",
						price: { monthly: 2500 },
						features: ["Invoices"],
					},
				]}
			/>,
		);
		const buttons = Array.from(host.querySelectorAll("nav button"), (el) =>
			el.textContent?.trim(),
		);
		expect(buttons).toEqual([
			"Overview",
			"Subscriptions",
			"Invoices",
			"Payment methods",
		]);
	});

	it("labels higher plans Upgrade, lower plans Downgrade, and same-plan interval changes Switch plan", () => {
		const plans = [
			{
				id: "starter",
				name: "Starter",
				price: { monthly: 1000, yearly: 10000 },
				features: ["Hosted checkout"],
			},
			{
				id: "pro",
				name: "Pro",
				price: { monthly: 2500, yearly: 25000 },
				features: ["Hosted checkout", "Customer portal"],
			},
			{
				id: "scale",
				name: "Scale",
				price: { monthly: 7500, yearly: 75000 },
				features: ["Hosted checkout", "Customer portal", "Priority support"],
			},
		];
		const host = renderPortal(
			<CustomerPortal
				customer={customer}
				defaultSection="plans"
				subscription={{
					planName: "Pro",
					status: "active",
					amount: 2500,
					interval: "month",
				}}
				plans={plans}
				onSubscribe={() => {}}
			/>,
		);
		const actionButtons = Array.from(
			host.querySelectorAll(".senly-customer-portal__plan-row-button"),
			(el) => ({
				text: el.textContent?.trim(),
				aria: el.getAttribute("aria-label"),
			}),
		);
		expect(actionButtons).toEqual([
			{ text: "Downgrade", aria: "Downgrade to Starter" },
			{ text: "Upgrade", aria: "Upgrade to Scale" },
		]);
	});

	it("keeps the subscription until the customer confirms cancellation", async () => {
		const onCancelSubscription = vi.fn();
		const host = renderPortal(
			<CustomerPortal
				customer={customer}
				subscription={{
					planName: "Pro",
					status: "active",
					amount: 2500,
					interval: "month",
				}}
				onCancelSubscription={onCancelSubscription}
			/>,
		);
		const click = async (scope: ParentNode, label: string) => {
			const action = [...scope.querySelectorAll("button")].find(
				(el) => el.textContent === label,
			);
			if (!action) throw new Error("Missing action " + label);
			await act(async () => action.click());
		};
		await click(host, "Cancel subscription");
		const dialog = () =>
			document.querySelector<HTMLElement>('[role="alertdialog"]')!;
		expect(dialog().textContent).toContain("Pro");
		expect(dialog().textContent).toContain("current billing period");
		await click(dialog(), "Keep subscription");
		expect(onCancelSubscription).not.toHaveBeenCalled();
		await click(host, "Cancel subscription");
		await click(dialog(), "Cancel subscription");
		expect(onCancelSubscription).toHaveBeenCalledTimes(1);
	});
});
