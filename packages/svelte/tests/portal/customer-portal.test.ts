import {
	createCheckoutClient,
	fill,
	type CustomerPortalClient,
	type CustomerPortalClientSnapshot,
	defaultCustomerPortalLabels,
} from "@senly/billing-core";
import {
	CustomerPortal as ReactCustomerPortal,
	type CustomerPortalSection,
} from "@senly/react";
import {
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/svelte";
import { createElement } from "react";
import { tick } from "svelte";
import { describe, expect, it, vi } from "vitest";

import { invoiceCheckoutContract as contract } from "../../../billing-core/tests/support/invoice-checkout";
import CustomerPortal, {
	type CustomerPortalProps,
} from "../../src/components/portal/CustomerPortal.svelte";
import { expectNoAxeViolations } from "../a11y";
import BoundPortalFixture from "./bound-portal-fixture.svelte";
import {
	customer,
	fullProps,
	invoices,
	plans,
	renderReact,
	renderSvelte,
	tree,
} from "./fixtures";

type ReactProps = Parameters<typeof ReactCustomerPortal>[0];

const sections: CustomerPortalSection[] = [
	"overview",
	"plans",
	"payment-methods",
	"invoices",
	"usage",
];

const callbacks = {
	onSubscribe: () => {},
	onChangePlan: () => {},
	onCancelSubscription: () => {},
	onResumeSubscription: () => {},
	onUpdatePaymentMethod: () => {},
	onAddPaymentMethod: () => {},
	onMakeDefaultPaymentMethod: () => {},
	onRemovePaymentMethod: () => {},
	onEditBillingDetails: () => {},
	onViewInvoice: () => {},
	onPayInvoice: () => {},
};

const ignoredMarkup = {
	ignoreAttributesOn: {
		input: ["value"],
	},
	ignoreSelectors: [
		".senly-switch",
		"input[type='checkbox']",
		"[data-slot='chart'] > *",
	],
};

function requireHtmlElement(root: ParentNode, selector: string): HTMLElement {
	const element = root.querySelector(selector);
	if (!(element instanceof HTMLElement)) {
		throw new Error(`expected HTMLElement matching "${selector}"`);
	}
	return element;
}

async function expectParity(props: CustomerPortalProps) {
	const { class: className, ...rest } = props;
	// SAFETY: Parity fixtures only supply shared primitive/data props accepted by both React and Svelte CustomerPortal.
	const reactProps = { ...rest, className } as ReactProps;
	const reactHost = await renderReact(
		createElement(ReactCustomerPortal, reactProps),
	);
	await expectNoAxeViolations(reactHost);
	const react = tree(reactHost, ignoredMarkup);
	const svelteHost = await renderSvelte(CustomerPortal, props);
	expect(tree(svelteHost, ignoredMarkup)).toEqual(react);
	await expectNoAxeViolations(svelteHost);
}

describe("CustomerPortal parity", () => {
	for (const section of sections) {
		it(`matches React on the ${section} section with every prop`, async () => {
			await expectParity({
				...fullProps,
				...callbacks,
				section,
				class: "consumer",
			});
		});
	}

	it("matches React with the bare minimum", async () => {
		await expectParity({ customer });
	});

	it("matches React with an open checkout drawer", async () => {
		await expectParity({
			...fullProps,
			section: "plans",
			checkoutPlanId: "pro",
		});
	});

	it("matches React on access, agents, account, seats, alerts, and stablecoins", async () => {
		const extendedProps: CustomerPortalProps = {
			...fullProps,
			...callbacks,
			access: {
				licenseKeys: [
					{
						id: "lk_1",
						name: "Northstar SDK",
						key: "SENLY-••••-9876",
						activations: 2,
						activationLimit: 5,
					},
				],
				downloads: [
					{
						id: "dl_1",
						name: "SDK Bundle",
						detail: "v2.4 · 14 MB",
						href: "/downloads/sdk.zip",
					},
				],
				communities: [
					{
						id: "cm_1",
						provider: "github",
						name: "GitHub Repo",
						account: "@elena",
					},
					{
						id: "cm_2",
						provider: "discord",
						name: "Discord",
						detail: "Private support channels",
						connectUrl: "/connect/discord",
					},
				],
			},
			agentOrders: [
				{
					id: "ao_1",
					agentName: "InfraBot",
					description: "Extra GPU nodes",
					amount: "USD 120.00",
					date: "Dec 9",
					status: "requires_approval",
					limit: "USD 100.00",
					approveBy: "Dec 12",
				},
				{
					id: "ao_2",
					agentName: "OpsBot",
					description: "Monthly storage",
					amount: "USD 40.00",
					date: "Dec 1",
					status: "completed",
				},
			],
			onApproveAgentOrder: () => {},
			onRejectAgentOrder: () => {},
			seats: {
				total: 5,
				holders: [
					{
						id: "sh_1",
						name: "Elena Vance",
						detail: "Owner",
						removable: false,
					},
					{ id: "sh_2", name: "Liam Chen", detail: "Member" },
				],
			},
			onRemoveSeat: () => {},
			usageAlerts: [{ id: "al_1", meterId: "tokens", percent: 80 }],
			onAddUsageAlert: () => {},
			onUpdateUsageAlert: () => {},
			onDeleteUsageAlert: () => {},
			account: {
				firstName: "Elena",
				lastName: "Vance",
				phone: "+254708000001",
				email: "elena@northstar.dev",
			},
			onSaveAccount: () => {},
			stablecoins: {
				assets: ["USDC", "USDT"],
				networks: ["Base", "Polygon"],
			},
		};
		for (const section of [
			"overview",
			"payment-methods",
			"usage",
			"access",
			"agents",
			"account",
		] as const) {
			await expectParity({ ...extendedProps, section });
		}
	});

	it("matches React for a cancelling trial and read-only invoices", async () => {
		await expectParity({
			customer,
			subscription: {
				planName: "Pro",
				status: "trialing",
				amount: "KES 3,000",
				interval: "year",
				trialEndsOn: "Mar 1",
				cancelAtPeriodEnd: true,
			},
			paymentMethod: { label: "M-Pesa", detail: "+254 •••• 678" },
			invoices,
			title: "Your billing",
			description: "",
			labels: { overview: "Home", poweredBy: "Built by" },
			section: "invoices",
		});
	});

	it("matches React when the requested section is unavailable", async () => {
		await expectParity({ customer, section: "usage" });
	});

	it("renders invoice dates without whitespace between the spans", async () => {
		const root = await renderSvelte(CustomerPortal, {
			customer,
			invoices,
			section: "invoices",
		});
		const dates = [
			...root.querySelectorAll(".senly-customer-portal__invoice-dates"),
		];
		expect(dates.map((node) => node.textContent)).toContain(
			"Feb 1 · Due Feb 15",
		);
		for (const node of dates)
			expect(
				[...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE),
			).toBe(false);
	});
});

describe("CustomerPortal behaviour", () => {
	it("shows billable usage and omits the pay action for uncollectible invoices", () => {
		const { container } = render(CustomerPortal, {
			customer,
			invoices: [{ ...invoices[0]!, status: "uncollectible" }],
			onPayInvoice: vi.fn(),
			usage: [
				{
					id: "mtr_1",
					name: "API calls",
					used: 100,
					unit: "",
					availableCredits: 0,
					billableUsage: 60,
				},
			],
		});
		expect(container.textContent).toContain("0 credits left · 60 billable");
		expect(container.textContent).toContain("Uncollectible");
		expect(container.textContent).not.toMatch(/Pay now|Limit reached|No limit/);
	});

	it("switches sections uncontrolled and reports each change", async () => {
		const onSectionChange = vi.fn();
		render(CustomerPortal, { ...fullProps, onSectionChange });

		await fireEvent.click(screen.getByRole("button", { name: "Invoices" }));
		expect(onSectionChange).toHaveBeenCalledWith("invoices");
		expect(
			screen.getByRole("heading", { level: 3, name: "Invoices" }),
		).toBeTruthy();
		expect(
			screen
				.getByRole("button", { name: "Invoices" })
				.getAttribute("aria-current"),
		).toBe("page");

		await fireEvent.click(
			screen.getByRole("button", { name: "Back to overview" }),
		);
		expect(onSectionChange).toHaveBeenLastCalledWith("overview");
		expect(
			screen.getByRole("heading", { level: 3, name: "Overview" }),
		).toBeTruthy();
	});

	it("starts on defaultSection and does not report reselecting the active section", async () => {
		const onSectionChange = vi.fn();
		render(CustomerPortal, {
			...fullProps,
			defaultSection: "payment-methods",
			onSectionChange,
		});

		expect(
			screen.getByRole("heading", { level: 3, name: "Payment methods" }),
		).toBeTruthy();
		await fireEvent.click(
			screen.getByRole("button", { name: "Payment methods" }),
		);
		expect(onSectionChange).not.toHaveBeenCalled();
	});

	it("goes to plans when changing plan", async () => {
		const onChangePlan = vi.fn();
		render(CustomerPortal, { ...fullProps, onChangePlan });

		await fireEvent.click(screen.getByRole("button", { name: "Change plan" }));
		expect(onChangePlan).toHaveBeenCalledOnce();
		expect(
			screen.getByRole("heading", {
				level: 3,
				name: defaultCustomerPortalLabels.plans,
			}),
		).toBeTruthy();
	});

	it("opens checkout, subscribes at the chosen interval and closes with Escape", async () => {
		const onSubscribe = vi.fn();
		const onCheckoutPlanIdChange = vi.fn();
		const { container } = render(CustomerPortal, {
			...fullProps,
			section: "plans",
			onSubscribe,
			onCheckoutPlanIdChange,
		});

		await fireEvent.click(screen.getByRole("switch"));
		const trigger = screen.getByRole("button", { name: "Upgrade to Pro" });
		await fireEvent.click(trigger);
		await tick();
		expect(onCheckoutPlanIdChange).toHaveBeenCalledWith("pro");

		const drawer = requireHtmlElement(
			container,
			".senly-customer-portal__drawer",
		);
		expect(drawer.dataset.open).toBe("true");
		expect(drawer.hasAttribute("inert")).toBe(false);
		expect(trigger.closest("[inert]")).not.toBeNull();
		expect(document.activeElement?.getAttribute("aria-label")).toBe(
			"Close checkout",
		);
		expect(drawer.textContent).toContain("Pro plan");
		expect(drawer.textContent).toContain("/ year");

		await fireEvent.click(
			requireHtmlElement(drawer, ".senly-customer-portal__subscribe"),
		);
		expect(onSubscribe).toHaveBeenCalledWith("pro", "yearly");

		await fireEvent.keyDown(drawer, { key: "Escape" });
		await tick();
		expect(onCheckoutPlanIdChange).toHaveBeenLastCalledWith(null);
		expect(drawer.hasAttribute("data-open")).toBe(false);
		expect(drawer.hasAttribute("inert")).toBe(true);
		expect(drawer.textContent).toContain("Pro plan");
		expect(document.activeElement).toBe(trigger);
	});

	it("closes uncontrolled checkout from the scrim", async () => {
		const { container } = render(CustomerPortal, {
			...fullProps,
			defaultSection: "plans",
		});
		const scrim = requireHtmlElement(
			container,
			".senly-customer-portal__scrim",
		);

		await fireEvent.click(
			screen.getByRole("button", { name: "Upgrade to Pro" }),
		);
		expect(scrim.dataset.open).toBe("true");
		await fireEvent.click(scrim);
		expect(scrim.hasAttribute("data-open")).toBe(false);
	});

	it("round-trips bind:section and bind:checkoutPlanId", async () => {
		const onSectionChange = vi.fn();
		const onCheckoutPlanIdChange = vi.fn();
		const { container, rerender } = render(BoundPortalFixture, {
			...fullProps,
			onSectionChange,
			onCheckoutPlanIdChange,
		});
		const bound = screen.getByTestId("bound");
		const drawer = requireHtmlElement(
			container,
			".senly-customer-portal__drawer",
		);

		await fireEvent.click(
			screen.getByRole("button", { name: defaultCustomerPortalLabels.plans }),
		);
		expect(onSectionChange).toHaveBeenCalledWith("plans");
		expect(bound.textContent).toBe("plans|none");

		await fireEvent.click(
			screen.getByRole("button", { name: "Upgrade to Pro" }),
		);
		expect(onCheckoutPlanIdChange).toHaveBeenCalledWith("pro");
		expect(bound.textContent).toBe("plans|pro");
		expect(drawer.dataset.open).toBe("true");

		await fireEvent.click(
			requireHtmlElement(container, ".senly-customer-portal__scrim"),
		);
		expect(bound.textContent).toBe("plans|none");

		await rerender({ section: "invoices", checkoutPlanId: "starter" });
		expect(
			screen.getByRole("heading", { level: 3, name: "Invoices" }),
		).toBeTruthy();
		expect(drawer.dataset.open).toBe("true");
		expect(drawer.textContent).toContain("Starter plan");
	});

	it("filters invoices and pays or opens them", async () => {
		const onViewInvoice = vi.fn();
		const onPayInvoice = vi.fn();
		const { container } = render(CustomerPortal, {
			...fullProps,
			section: "invoices",
			onViewInvoice,
			onPayInvoice,
		});
		const numbers = () =>
			Array.from(
				container.querySelectorAll(
					"tbody .senly-customer-portal__invoice-number",
				),
				(cell) => cell.textContent?.trim(),
			);

		expect(numbers()).toEqual(["INV-001", "INV-002", "INV-003", "INV-004"]);
		await fireEvent.click(screen.getByRole("button", { name: "Open" }));
		expect(
			container
				.querySelector(".senly-customer-portal__filter")
				?.getAttribute("data-filter"),
		).toBe("open");
		expect(numbers()).toEqual(["INV-002", "INV-003"]);

		await fireEvent.click(
			screen.getByRole("button", { name: "Pay now, invoice INV-002" }),
		);
		expect(onPayInvoice).toHaveBeenCalledWith("in_2");
		await fireEvent.click(
			screen.getByRole("button", { name: "Pay now, invoice INV-003" }),
		);
		expect(onPayInvoice).toHaveBeenCalledWith("in_3");
		expect(onViewInvoice).not.toHaveBeenCalled();

		await fireEvent.click(
			requireHtmlElement(container, "tbody tr td:nth-child(2)"),
		);
		expect(onViewInvoice).toHaveBeenCalledWith("in_2");
	});

	it("manages payment methods", async () => {
		const onMakeDefaultPaymentMethod = vi.fn();
		const onRemovePaymentMethod = vi.fn();
		const onAddPaymentMethod = vi.fn();
		render(CustomerPortal, {
			...fullProps,
			section: "payment-methods",
			onMakeDefaultPaymentMethod,
			onRemovePaymentMethod,
			onAddPaymentMethod,
		});

		await fireEvent.click(screen.getByRole("button", { name: "Make default" }));
		expect(onMakeDefaultPaymentMethod).toHaveBeenCalledWith("pm_2");

		await fireEvent.click(
			screen.getAllByRole("button", { name: "Add payment method" })[0]!,
		);
		expect(onAddPaymentMethod).toHaveBeenCalledOnce();

		await fireEvent.click(screen.getByRole("button", { name: "Remove" }));
		const dialog = await screen.findByRole("alertdialog");
		expect(dialog.textContent).toContain("+254 •••• 111");
		expect(onRemovePaymentMethod).not.toHaveBeenCalled();
		await fireEvent.click(
			within(dialog).getByRole("button", { name: "Remove" }),
		);
		expect(onRemovePaymentMethod).toHaveBeenCalledWith("pm_2");
	});

	it("collapses the plan comparison", async () => {
		const { container } = render(CustomerPortal, {
			customer,
			plans,
			section: "plans",
		});
		const toggle = screen.getByRole("button", { name: "Compare plans" });
		const body = requireHtmlElement(
			container,
			".senly-customer-portal__compare-body",
		);

		expect(toggle.getAttribute("aria-expanded")).toBe("true");
		expect(toggle.getAttribute("aria-controls")).toBe(body.id);
		await fireEvent.click(toggle);
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
		expect(body.hasAttribute("inert")).toBe(true);
	});

	it("drops the period after a text plan price, in the row and the checkout", () => {
		const { container } = render(CustomerPortal, {
			customer,
			plans,
			section: "plans",
			checkoutPlanId: "scale",
		});
		const period = (row: Element | null | undefined) =>
			row?.querySelector(".senly-customer-portal__muted")?.textContent?.trim();
		const rows = [
			...container.querySelectorAll(".senly-customer-portal__plan-row-price"),
		];

		expect(rows.map(period)).toEqual(["/ month", "/ month", undefined]);
		expect(rows[2]!.textContent).toContain("Custom");
		expect(
			period(
				container.querySelector(".senly-customer-portal__summary-row--plan dd"),
			),
		).toBeUndefined();
	});

	it("shows one balance line per currency and pays an invoice with a saved method as the first row via client.pay", async () => {
		const pay = vi.fn(contract.approve);
		const client = createCheckoutClient(contract.client(pay));
		const invoiceCheckout = vi.fn(async () => client);
		const { container } = render(CustomerPortal, {
			...fullProps,
			balances: contract.balances,
			invoiceCheckout,
		});

		const balanceFact = [
			...container.querySelectorAll(".senly-customer-portal__fact"),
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

		await fireEvent.click(
			screen.getByRole("button", { name: "Pay now, invoice INV-002" }),
		);
		await tick();
		await Promise.resolve();
		await tick();
		expect(invoiceCheckout).toHaveBeenCalledWith("in_2");

		const radios = [
			...container.querySelectorAll<HTMLInputElement>(
				'.senly-checkout__methods input[type="radio"]',
			),
		];
		expect(radios[0]?.value).toBe(contract.methodId);
		expect(radios[0]?.checked).toBe(true);

		const destroySpy = vi.spyOn(client, "destroy");
		await fireEvent.submit(
			container.querySelector<HTMLFormElement>(".senly-checkout form")!,
		);
		await tick();
		expect(pay).toHaveBeenCalledTimes(1);
		expect(pay).toHaveBeenCalledWith(
			expect.objectContaining({
				idempotencyKey: expect.any(String),
				selection: { id: contract.methodId },
			}),
			expect.any(AbortSignal),
		);
		await fireEvent.click(
			screen.getByRole("button", { name: "Close checkout" }),
		);
		await tick();
		expect(destroySpy).toHaveBeenCalledTimes(1);
	});
});

function fakePortalClient(initial: CustomerPortalClientSnapshot) {
	let snapshot = initial;
	const listeners = new Set<() => void>();
	const client: CustomerPortalClient = {
		getSnapshot: () => snapshot,
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		refresh: vi.fn(async () => {}),
		invoicePdfUrl: (id) => `https://api.example.com/invoices/${id}.pdf`,
		invoiceCheckout: vi.fn(() =>
			Promise.reject(new Error("No invoice checkout in this test.")),
		),
		changePlan: vi.fn(async () => {}),
		cancelSubscription: vi.fn(async () => {}),
		resumeSubscription: vi.fn(async () => {}),
		makeDefaultPaymentMethod: vi.fn(async () => {}),
		addPaymentMethod: vi.fn(async () => {}),
		dismissMethodConfirmation: vi.fn(),
		destroy: () => {},
	};
	return {
		client,
		listenerCount: () => listeners.size,
		set(next: Partial<CustomerPortalClientSnapshot>) {
			snapshot = { ...snapshot, ...next };
			for (const listener of listeners) listener();
		},
	};
}

const portalData: NonNullable<CustomerPortalClientSnapshot["data"]> = {
	merchantName: null,
	customer,
	subscription: {
		id: "sub_1",
		planName: "Starter",
		status: "active",
		amount: "KES 1,000.00",
		interval: "month",
		intervalCount: 3,
		collection: "automatic",
		paymentMethodId: null,
	},
	paymentMethods: [
		{
			id: "pm_1",
			label: "M-Pesa",
			currency: "KES",
			isDefault: true,
		},
		{ id: "pm_2", label: "Airtel Money" },
	],
	invoices: [],
	balances: [],
};

const idleSnapshot = {
	pending: null,
	actionError: null,
	methodConfirmation: null,
};

describe("CustomerPortal with a client", () => {
	it("cancels the current subscription only after confirmation", async () => {
		const { client } = fakePortalClient({
			status: "ready",
			data: portalData,
			...idleSnapshot,
		});
		render(CustomerPortal, { client });
		const cancel = screen.getByRole("button", { name: "Cancel subscription" });
		await fireEvent.click(cancel);
		const keep = await screen.findByRole("button", {
			name: "Keep subscription",
		});
		await waitFor(() => expect(document.activeElement === keep).toBe(true));
		await fireEvent.click(keep);
		await waitFor(() => expect(document.activeElement === cancel).toBe(true));
		expect(client.cancelSubscription).not.toHaveBeenCalled();

		await fireEvent.click(cancel);
		const dialog = await screen.findByRole("alertdialog", { name: /Starter/ });
		await fireEvent.click(
			within(dialog).getByRole("button", { name: "Cancel subscription" }),
		);
		expect(client.cancelSubscription).toHaveBeenCalledTimes(1);
		expect(client.cancelSubscription).toHaveBeenCalledWith("sub_1");
	});

	it("closes a plan review if a refresh selects another subscription with the same offer", async () => {
		const subscription = {
			...portalData.subscription!,
			planChanges: [
				{
					priceId: "price_pro",
					name: "Pro",
					amount: "KES 2,000.00",
					kind: "upgrade" as const,
					effectiveOn: null,
				},
			],
		};
		const fake = fakePortalClient({
			status: "ready",
			data: { ...portalData, subscription },
			...idleSnapshot,
		});
		render(CustomerPortal, { client: fake.client });
		await fireEvent.click(screen.getByRole("button", { name: "Change plan" }));
		await fireEvent.click(
			screen.getByRole("button", { name: "Upgrade to Pro" }),
		);
		expect(
			screen.getByRole("button", { name: "Confirm upgrade" }),
		).toBeTruthy();

		fake.set({
			data: { ...portalData, subscription: { ...subscription, id: "sub_2" } },
		});
		await tick();
		expect(
			screen.queryByRole("button", { name: "Confirm upgrade" }),
		).toBeNull();
		expect(
			screen
				.getByRole("button", { name: "Change plan" })
				.getAttribute("aria-expanded"),
		).toBe("false");
	});

	it("keeps a new client's review open when the previous change finishes", async () => {
		const snapshot: CustomerPortalClientSnapshot = {
			status: "ready",
			data: {
				...portalData,
				subscription: {
					...portalData.subscription!,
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
			},
			...idleSnapshot,
		};
		const first = fakePortalClient(snapshot);
		const second = fakePortalClient(snapshot);
		const change = Promise.withResolvers<void>();
		first.client.changePlan = vi.fn(() => change.promise);
		const { rerender, unmount } = render(CustomerPortal, {
			client: first.client,
		});
		const click = (name: string) =>
			fireEvent.click(screen.getByRole("button", { name }));
		await click("Change plan");
		await click("Upgrade to Pro");
		await click("Confirm upgrade");
		expect(first.client.changePlan).toHaveBeenCalledWith("sub_1", "pro");

		await rerender({ client: second.client });
		expect(first.listenerCount()).toBe(0);
		expect(
			screen.queryByRole("button", { name: "Confirm upgrade" }),
		).toBeNull();
		await click("Change plan");
		await click("Upgrade to Pro");
		change.resolve();
		await tick();
		expect(
			screen.getByRole("button", { name: "Confirm upgrade" }),
		).toBeTruthy();
		unmount();
		expect(second.listenerCount()).toBe(0);
	});

	it("shows the loading message, then the session data", async () => {
		const fake = fakePortalClient({
			status: "loading",
			data: null,
			...idleSnapshot,
		});
		const { unmount } = render(CustomerPortal, { client: fake.client });
		expect(screen.getByRole("status").textContent).toContain("Loading");
		fake.set({ status: "ready", data: portalData });
		await tick();
		expect(screen.getByText("Ada Lovelace")).toBeTruthy();
		expect(screen.getByText("Starter")).toBeTruthy();
		expect(screen.getByText("/ 3 months")).toBeTruthy();
		unmount();
		expect(fake.listenerCount()).toBe(0);
	});

	it("keeps keyboard focus through a pending cancellation and its completion", async () => {
		const { client, set } = fakePortalClient({
			status: "ready",
			data: portalData,
			...idleSnapshot,
		});
		client.cancelSubscription = async (id) =>
			set({ pending: { action: "cancel", id } });
		render(CustomerPortal, { client });
		const trigger = screen.getByRole("button", { name: "Cancel subscription" });
		await fireEvent.click(trigger);
		const dialog = await screen.findByRole("alertdialog");
		await fireEvent.click(
			within(dialog).getByRole("button", { name: "Cancel subscription" }),
		);
		await waitFor(() => expect(document.activeElement === trigger).toBe(true));
		await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
		await fireEvent.click(trigger);
		expect(screen.queryByRole("alertdialog")).toBeNull();
		set({
			pending: null,
			data: {
				...portalData,
				subscription: { ...portalData.subscription!, cancelAtPeriodEnd: true },
			},
		});
		await tick();
		expect(document.activeElement?.textContent).toBe("Overview");
	});

	it("shows the expired message when the session is no longer valid", () => {
		const fake = fakePortalClient({
			status: "expired",
			data: null,
			...idleSnapshot,
		});
		render(CustomerPortal, { client: fake.client });
		expect(screen.getByRole("status").textContent?.trim()).toBe(
			defaultCustomerPortalLabels.portalExpiredMessage,
		);
	});

	it("retries loading after an error", async () => {
		const fake = fakePortalClient({
			status: "error",
			data: null,
			...idleSnapshot,
		});
		render(CustomerPortal, { client: fake.client });
		await fireEvent.click(
			screen.getByRole("button", {
				name: defaultCustomerPortalLabels.portalRetryLabel,
			}),
		);
		expect(fake.client.refresh).toHaveBeenCalledTimes(1);
	});

	it("makes a payment method the default through the client and shows its error", async () => {
		const fake = fakePortalClient({
			status: "ready",
			data: portalData,
			...idleSnapshot,
		});
		render(CustomerPortal, {
			client: fake.client,
			defaultSection: "payment-methods",
		});
		const button = screen.getByRole("button", {
			name: defaultCustomerPortalLabels.makeDefault,
		});
		await fireEvent.click(button);
		expect(fake.client.makeDefaultPaymentMethod).toHaveBeenCalledWith("pm_2");
		fake.set({
			pending: { action: "make_default", id: "pm_2" },
			actionError: "The payment method could not be updated.",
		});
		await tick();
		expect(button.hasAttribute("disabled")).toBe(true);
		expect(button.getAttribute("aria-busy")).toBe("true");
		expect(screen.getByRole("alert").textContent).toBe(
			"The payment method could not be updated.",
		);
	});

	it("uses the merchant name as the title when the host passes none", () => {
		const fake = fakePortalClient({
			status: "ready",
			data: { ...portalData, merchantName: "Acme Ltd" },
			...idleSnapshot,
		});
		render(CustomerPortal, { client: fake.client });
		expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
			"Acme Ltd",
		);
	});

	it("shows the next charge sentence in place of the renewal line", () => {
		const fake = fakePortalClient({
			status: "ready",
			data: {
				...portalData,
				subscription: {
					...portalData.subscription!,
					nextChargeOn: "Feb 1, 2027",
					collection: "invoice",
				},
			},
			...idleSnapshot,
		});
		render(CustomerPortal, { client: fake.client });
		expect(
			screen.getByText(
				fill(defaultCustomerPortalLabels.nextChargeInvoice, {
					date: "Feb 1, 2027",
					amount: "KES 1,000.00",
				}),
			),
		).toBeTruthy();
	});

	it("adds an M-Pesa number through the client", async () => {
		const fake = fakePortalClient({
			status: "ready",
			data: portalData,
			...idleSnapshot,
		});
		render(CustomerPortal, {
			client: fake.client,
			defaultSection: "payment-methods",
		});
		const addButtons = screen.getAllByRole("button", {
			name: defaultCustomerPortalLabels.addNumber,
		});
		const addButton = addButtons[0];
		expect(addButton).toBeTruthy();
		if (addButton) await fireEvent.click(addButton);
		await tick();
		const input = screen.getByLabelText(
			defaultCustomerPortalLabels.phoneNumberLabel,
		);
		expect(document.activeElement).toBe(input);
		const send = screen.getByRole("button", {
			name: defaultCustomerPortalLabels.sendPromptLabel,
		});
		await fireEvent.input(input, { target: { value: "123" } });
		await fireEvent.click(send);
		await tick();
		expect(input.getAttribute("aria-invalid")).toBe("true");
		const errorId = input.getAttribute("aria-describedby");
		expect(
			errorId && document.getElementById(errorId)?.textContent?.trim(),
		).toBe(defaultCustomerPortalLabels.phoneInvalid);
		expect(fake.client.addPaymentMethod).not.toHaveBeenCalled();

		await fireEvent.input(input, { target: { value: "0712345678" } });
		await fireEvent.click(send);
		expect(fake.client.addPaymentMethod).toHaveBeenCalledWith("0712345678");

		fake.set({
			methodConfirmation: {
				status: "awaiting_approval",
				phone: "0712345678",
				amount: "KES 1.00",
			},
		});
		await tick();
		expect(screen.getByRole("status").textContent?.trim()).toBe(
			fill(defaultCustomerPortalLabels.methodAwaitingApproval, {
				amount: "KES 1.00",
				phone: "0712345678",
			}),
		);
	});
});
