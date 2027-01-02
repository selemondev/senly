import {
	createCheckoutClient,
	CUSTOMER_PORTAL_DEFAULTS,
	type CustomerPortalClient,
	type CustomerPortalClientSnapshot,
	type CustomerPortalData,
	type CustomerPortalSection,
	defaultCustomerPortalLabels,
	HOLD_DEFAULTS,
} from "@senly/billing-core";
import NumberFlowLite from "@senly/billing-core/number-flow";
import {
	SIMULATED_INJECTED_WALLET,
	simulatedConnector,
	simulatedFamilyClient,
	simulatedTransport,
} from "@senly/billing-core/test-support";
import {
	type DOMWrapper,
	flushPromises,
	mount,
	type VueWrapper,
} from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, nextTick, ref } from "vue";

import { invoiceCheckoutContract as contract } from "../../../billing-core/tests/support/invoice-checkout";
import {
	AnimatedNumber,
	CustomerPortal,
	type CustomerPortalProps,
	HoldToConfirm,
	type HoldToConfirmProps,
	ScrollFadeList,
} from "../../src/components/portal";

const wrappers: VueWrapper[] = [];
const attach = <T extends VueWrapper>(wrapper: T) => {
	wrappers.push(wrapper);
	return wrapper;
};

afterEach(() => {
	for (const wrapper of wrappers.splice(0)) wrapper.unmount();
	document.body.innerHTML = "";
	vi.useRealTimers();
});

describe("HoldToConfirm", () => {
	beforeEach(() => vi.useFakeTimers());

	type HoldMountProps = Partial<HoldToConfirmProps> & {
		onConfirm?: () => void;
	};

	const mountHold = (props: HoldMountProps = {}) =>
		attach(
			mount(HoldToConfirm, {
				props: { label: "Remove", holdLabel: "Keep holding", ...props },
				attachTo: document.body,
			}),
		);

	const press = async (wrapper: VueWrapper) => {
		const button = wrapper.get<HTMLButtonElement>(".senly-hold__button");
		button.element.setPointerCapture = () => {};
		await button.trigger("pointerdown", { button: 0, pointerId: 1 });
		return button;
	};

	it("confirms after the hold and the undo window", async () => {
		const wrapper = mountHold({ durationMs: 500, undoMs: 1000 });
		const button = await press(wrapper);
		expect(wrapper.attributes("data-state")).toBe("holding");
		expect(button.get(".senly-hold__label").text()).toBe("Keep holding");

		vi.advanceTimersByTime(500);
		await nextTick();
		expect(wrapper.attributes("data-state")).toBe("pending");
		expect(wrapper.find(".senly-hold__undo").exists()).toBe(true);
		expect(wrapper.get("[aria-live]").text()).toBe(
			HOLD_DEFAULTS.pendingAnnouncement,
		);
		expect(wrapper.emitted("confirm")).toBeUndefined();

		vi.advanceTimersByTime(1000);
		await nextTick();
		expect(wrapper.emitted("confirm")).toHaveLength(1);
		expect(wrapper.attributes("data-state")).toBe("idle");
	});

	it("cancels when released early", async () => {
		const wrapper = mountHold({ durationMs: 500 });
		const button = await press(wrapper);
		vi.advanceTimersByTime(300);
		await button.trigger("pointerup");
		expect(wrapper.attributes("data-state")).toBe("idle");
		vi.advanceTimersByTime(5000);
		expect(wrapper.emitted("confirm")).toBeUndefined();
	});

	it("ignores secondary buttons", async () => {
		const wrapper = mountHold();
		await wrapper
			.get(".senly-hold__button")
			.trigger("pointerdown", { button: 2 });
		expect(wrapper.attributes("data-state")).toBe("idle");
	});

	it("holds with the keyboard and moves focus to Undo and back", async () => {
		const wrapper = mountHold({ durationMs: 200, undoMs: 1000 });
		const button = wrapper.get<HTMLButtonElement>(".senly-hold__button");
		button.element.focus();
		await button.trigger("keydown", { key: " " });
		expect(wrapper.attributes("data-state")).toBe("holding");

		vi.advanceTimersByTime(200);
		await nextTick();
		await nextTick();
		const undo = wrapper.get<HTMLButtonElement>(".senly-hold__undo");
		expect(document.activeElement).toBe(undo.element);

		await undo.trigger("click");
		await nextTick();
		expect(wrapper.emitted("undo")).toHaveLength(1);
		expect(document.activeElement).toBe(
			wrapper.get(".senly-hold__button").element,
		);
		vi.advanceTimersByTime(5000);
		expect(wrapper.emitted("confirm")).toBeUndefined();
	});

	it("does nothing while disabled", async () => {
		const wrapper = mountHold({ disabled: true });
		await press(wrapper);
		expect(wrapper.attributes("data-state")).toBe("idle");
	});

	it("commits a pending confirmation when unmounted", async () => {
		const onConfirm = vi.fn();
		const wrapper = mountHold({ durationMs: 100, onConfirm });
		await press(wrapper);
		vi.advanceTimersByTime(100);
		await nextTick();
		wrapper.unmount();
		wrappers.splice(wrappers.indexOf(wrapper), 1);
		expect(onConfirm).toHaveBeenCalledTimes(1);
	});

	it("exposes its timings as CSS variables", () => {
		const wrapper = mountHold({ durationMs: 900, undoMs: 3000 });
		if (!(wrapper.element instanceof HTMLElement)) {
			throw new Error("expected an HTMLElement");
		}
		const style = wrapper.element.style;
		expect(style.getPropertyValue("--senly-hold-ms")).toBe("900ms");
		expect(style.getPropertyValue("--senly-hold-undo-ms")).toBe("3000ms");
	});
});

describe("ScrollFadeList", () => {
	it("marks the edges that have more content", async () => {
		const wrapper = attach(
			mount(ScrollFadeList, { slots: { default: () => h("p", "Row") } }),
		);
		if (!(wrapper.element instanceof HTMLElement)) {
			throw new Error("expected an HTMLElement");
		}
		const node = wrapper.element;
		Object.defineProperty(node, "clientHeight", { value: 100 });
		Object.defineProperty(node, "scrollHeight", { value: 300 });
		node.scrollTop = 50;
		node.dispatchEvent(new Event("scroll"));
		expect(node.hasAttribute("data-fade-top")).toBe(true);
		expect(node.hasAttribute("data-fade-bottom")).toBe(true);
	});
});

describe("AnimatedNumber", () => {
	it("hands the element formatted data and follows updates", async () => {
		const setData = vi.spyOn(NumberFlowLite.prototype, "data", "set");
		const value = ref(1234.5);
		const wrapper = attach(
			mount(
				defineComponent(
					() => () =>
						h(AnimatedNumber, {
							value: value.value,
							locales: "en-US",
							format: { style: "currency", currency: "USD" },
							prefix: "~",
						}),
				),
				{ attachTo: document.body },
			),
		);
		const element = wrapper.get("number-flow-vue").element;
		expect(element).toBeInstanceOf(NumberFlowLite);
		expect(setData.mock.lastCall?.[0]?.valueAsString).toBe("~$1,234.50");
		expect(element.shadowRoot).not.toBeNull();
		value.value = 99;
		await nextTick();
		expect(setData.mock.lastCall?.[0]?.valueAsString).toBe("~$99.00");
		setData.mockRestore();
	});

	it("measures before Vue patches and animates after the whole tree, once per change, like React", async () => {
		const calls: string[] = [];
		const willUpdate = vi
			.spyOn(NumberFlowLite.prototype, "willUpdate")
			.mockImplementation(() => calls.push("will"));
		const didUpdate = vi
			.spyOn(NumberFlowLite.prototype, "didUpdate")
			.mockImplementation(() =>
				calls.push(`did:${document.querySelector(".after")?.textContent}`),
			);
		const value = ref(10);
		attach(
			mount(
				defineComponent(
					() => () =>
						h("p", [
							h(AnimatedNumber, { value: value.value }),
							h(
								"span",
								{ class: "after" },
								value.value > 10 ? "/ year" : "/ month",
							),
						]),
				),
				{ attachTo: document.body },
			),
		);
		const setData = vi
			.spyOn(NumberFlowLite.prototype, "data", "set")
			.mockImplementation(() => calls.push("data"));
		expect(calls).toEqual([]);

		value.value = 100;
		await nextTick();
		expect(calls).toEqual(["will", "data", "did:/ year"]);
		willUpdate.mockRestore();
		didUpdate.mockRestore();
		setData.mockRestore();
	});
});

const plans = [
	{
		id: "starter",
		name: "Starter",
		price: { monthly: 1000, yearly: 10000 },
		features: ["1 project"],
	},
	{
		id: "pro",
		name: "Pro",
		price: { monthly: 2500, yearly: 25000 },
		features: ["1 project", "10 projects"],
	},
];

const invoices = [
	{
		id: "in_1",
		number: "INV-001",
		date: "1 Oct",
		amount: "KES 1",
		status: "paid" as const,
	},
	{
		id: "in_2",
		number: "INV-002",
		date: "1 Sep",
		amount: "KES 2",
		status: "overdue" as const,
	},
	{
		id: "in_3",
		number: "INV-003",
		date: "1 Aug",
		amount: "KES 3",
		status: "open" as const,
	},
	{
		id: "in_4",
		number: "INV-004",
		date: "1 Jul",
		amount: "KES 4",
		status: "paid" as const,
	},
];

const basePortal = {
	customer: { name: "Amina", email: "amina@example.com" },
	subscription: {
		planName: "Starter",
		status: "active" as const,
		amount: 1000,
		interval: "month" as const,
	},
	paymentMethods: [
		{ id: "pm_1", label: "M-Pesa", isDefault: true },
		{ id: "pm_2", label: "T-Kash" },
	],
	plans,
	invoices,
};

const mountPortal = (props: Partial<CustomerPortalProps> = {}) =>
	attach(
		mount(CustomerPortal, {
			props: { ...basePortal, ...props },
			attachTo: document.body,
		}),
	);

const navButton = (wrapper: VueWrapper, label: string) =>
	wrapper
		.findAll(".senly-customer-portal__nav-item")
		.find((button) => button.text() === label)!;

describe("CustomerPortal", () => {
	it("shows billable usage and omits the pay action for uncollectible invoices", () => {
		const wrapper = mountPortal({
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
		expect(wrapper.text()).toContain("0 credits left · 60 billable");
		expect(wrapper.text()).toContain("Uncollectible");
		expect(wrapper.text()).not.toMatch(/Pay now|Limit reached|No limit/);
	});

	it("switches sections from the nav and reports them", async () => {
		const onSectionChange = vi.fn();
		const wrapper = mountPortal({ onSectionChange });
		await navButton(wrapper, "Invoices").trigger("click");
		expect(
			wrapper.get(".senly-customer-portal__panel").attributes("data-section"),
		).toBe("invoices");
		expect(navButton(wrapper, "Invoices").attributes("aria-current")).toBe(
			"page",
		);
		expect(onSectionChange).toHaveBeenCalledWith("invoices");
		expect(wrapper.emitted("update:section")).toEqual([["invoices"]]);

		await wrapper.get(".senly-customer-portal__back").trigger("click");
		expect(
			wrapper.get(".senly-customer-portal__panel").attributes("data-section"),
		).toBe("overview");
	});

	it("keeps a bound section fixed until the parent changes it", async () => {
		const onSectionChange = vi.fn();
		const wrapper = mountPortal({
			section: "payment-methods",
			onSectionChange,
		});
		const panel = () =>
			wrapper.get(".senly-customer-portal__panel").attributes("data-section");
		expect(panel()).toBe("payment-methods");

		await navButton(wrapper, "Invoices").trigger("click");
		expect(panel()).toBe("payment-methods");
		expect(onSectionChange).toHaveBeenCalledWith("invoices");
		expect(wrapper.emitted("update:section")).toEqual([["invoices"]]);

		await wrapper.setProps({ section: "plans" });
		expect(panel()).toBe("plans");
	});

	it("starts uncontrolled from defaultSection", async () => {
		const wrapper = mountPortal({ defaultSection: "invoices" });
		const panel = () =>
			wrapper.get(".senly-customer-portal__panel").attributes("data-section");
		expect(panel()).toBe("invoices");
		await navButton(wrapper, defaultCustomerPortalLabels.plans).trigger(
			"click",
		);
		expect(panel()).toBe("plans");
	});

	it("round-trips v-model:section", async () => {
		const section = ref<CustomerPortalSection>("overview");
		const wrapper = attach(
			mount(
				defineComponent(
					() => () =>
						h(CustomerPortal, {
							...basePortal,
							section: section.value,
							"onUpdate:section": (next: CustomerPortalSection) => {
								section.value = next;
							},
						}),
				),
			),
		);
		await navButton(wrapper, "Invoices").trigger("click");
		expect(section.value).toBe("invoices");
		expect(
			wrapper.get(".senly-customer-portal__panel").attributes("data-section"),
		).toBe("invoices");
	});

	it("keeps a bound checkout plan fixed until the parent changes it", async () => {
		const onCheckoutPlanIdChange = vi.fn();
		const wrapper = mountPortal({
			section: "plans",
			checkoutPlanId: null,
			onCheckoutPlanIdChange,
		});
		const drawer = wrapper.get("[role='dialog']");
		await wrapper.get("[aria-label='Upgrade to Pro']").trigger("click");
		expect(drawer.attributes("data-open")).toBeUndefined();
		expect(onCheckoutPlanIdChange).toHaveBeenCalledWith("pro");
		expect(wrapper.emitted("update:checkoutPlanId")).toEqual([["pro"]]);

		await wrapper.setProps({ checkoutPlanId: "pro" });
		expect(drawer.attributes("data-open")).toBe("true");
		await wrapper.trigger("keydown", { key: "Escape" });
		expect(drawer.attributes("data-open")).toBe("true");
		expect(onCheckoutPlanIdChange).toHaveBeenLastCalledWith(null);
	});

	it("change plan reports and opens the plans section", async () => {
		const onChangePlan = vi.fn();
		const wrapper = mountPortal({ onChangePlan });
		const change = wrapper
			.findAll("button")
			.find((button) => button.text() === "Change plan")!;
		await change.trigger("click");
		expect(onChangePlan).toHaveBeenCalledTimes(1);
		expect(
			wrapper.get(".senly-customer-portal__panel").attributes("data-section"),
		).toBe("plans");
	});

	it("checks out a plan in the drawer, yearly when billed annually", async () => {
		const onSubscribe = vi.fn();
		const wrapper = mountPortal({ section: "plans", onSubscribe });
		await wrapper
			.get(".senly-customer-portal__annual .senly-switch")
			.trigger("click");

		const subscribe = wrapper.get<HTMLButtonElement>(
			"[aria-label='Upgrade to Pro']",
		);
		subscribe.element.focus();
		await subscribe.trigger("click");
		await flushPromises();
		const drawer = wrapper.get("[role='dialog']");
		expect(drawer.attributes("data-open")).toBe("true");
		expect(drawer.attributes("inert")).toBeUndefined();
		expect(subscribe.element.closest("[inert]")).not.toBeNull();
		expect(drawer.text()).toContain("Pro plan");
		expect(document.activeElement).toBe(
			wrapper.get("[aria-label='Close checkout']").element,
		);
		expect(wrapper.emitted("update:checkoutPlanId")).toEqual([["pro"]]);

		await drawer.get(".senly-customer-portal__subscribe").trigger("click");
		expect(onSubscribe).toHaveBeenCalledWith("pro", "yearly");

		await wrapper.trigger("keydown", { key: "Escape" });
		await flushPromises();
		expect(drawer.attributes("data-open")).toBeUndefined();
		expect(drawer.text()).toContain("Pro plan");
		expect(document.activeElement).toBe(subscribe.element);
	});

	it("filters invoices", async () => {
		const wrapper = mountPortal({ section: "invoices" });
		expect(wrapper.findAll(".senly-customer-portal__invoice")).toHaveLength(4);
		const paid = wrapper
			.findAll(".senly-customer-portal__filter-item")
			.find((button) => button.text() === "Paid")!;
		await paid.trigger("click");
		expect(paid.attributes("aria-pressed")).toBe("true");
		expect(
			wrapper.get(".senly-customer-portal__filter").attributes("data-filter"),
		).toBe("paid");
		expect(
			wrapper
				.findAll(".senly-customer-portal__invoice-number")
				.map((n) => n.text()),
		).toEqual(["INV-001", "INV-004"]);
	});

	it("opens invoices from the row and pays without opening", async () => {
		const onViewInvoice = vi.fn();
		const onPayInvoice = vi.fn();
		const wrapper = mountPortal({ onViewInvoice, onPayInvoice });
		const rows = wrapper.findAll(".senly-customer-portal__invoice");
		expect(rows).toHaveLength(3);
		await rows[0]!
			.get(".senly-customer-portal__invoice-dates")
			.trigger("click");
		expect(onViewInvoice).toHaveBeenCalledWith("in_1");

		await rows[1]!
			.get("[aria-label='Pay now, invoice INV-002']")
			.trigger("click");
		expect(onPayInvoice).toHaveBeenCalledWith("in_2");
		expect(onViewInvoice).toHaveBeenCalledTimes(1);
	});

	it("shows View all only past the overview limit and no actions without handlers", () => {
		const wrapper = mountPortal();
		expect(wrapper.text()).toContain("View all");
		expect(wrapper.find(".senly-customer-portal__invoice-open").exists()).toBe(
			false,
		);
		expect(wrapper.find("[aria-label^='Pay now']").exists()).toBe(false);
		expect(wrapper.find("[data-interactive]").exists()).toBe(false);
	});

	function dialogButton(label: string) {
		const dialog = document.querySelector('[role="alertdialog"]')!;
		return Array.from(dialog.querySelectorAll("button")).find(
			(button) => button.textContent?.trim() === label,
		)!;
	}

	it("lets the customer keep the subscription or explicitly confirm cancellation", async () => {
		const onCancelSubscription = vi.fn();
		const wrapper = mountPortal({
			onCancelSubscription,
			labels: {
				cancelPlan: "End membership",
				keepSubscription: "Keep membership",
			},
		});
		const button = wrapper
			.findAll("button")
			.find((item) => item.text() === "End membership")!;
		await button.trigger("click");
		await flushPromises();
		const keep = dialogButton("Keep membership");
		expect(document.activeElement).toBe(keep);
		keep.click();
		await flushPromises();
		expect(onCancelSubscription).not.toHaveBeenCalled();
		await button.trigger("click");
		await flushPromises();
		dialogButton("End membership").click();
		expect(onCancelSubscription).toHaveBeenCalledTimes(1);
	});

	it("confirms the selected seat before removing it", async () => {
		const onRemoveSeat = vi.fn();
		const wrapper = mountPortal({
			seats: {
				total: 2,
				holders: [
					{ id: "s1", name: "Riley", removable: false },
					{ id: "s2", name: "Sam" },
				],
			},
			onRemoveSeat,
		});
		const buttons = wrapper
			.findAll("button")
			.filter((item) => item.text() === "Remove");
		expect(buttons).toHaveLength(1);
		await buttons[0]!.trigger("click");
		await flushPromises();
		expect(
			document.querySelector('[role="alertdialog"]')?.textContent,
		).toContain("Sam");
		expect(onRemoveSeat).not.toHaveBeenCalled();
		dialogButton("Remove").click();
		expect(onRemoveSeat).toHaveBeenCalledWith("s2");
	});

	it("manages payment methods", async () => {
		const onMakeDefaultPaymentMethod = vi.fn();
		const onRemovePaymentMethod = vi.fn();
		const onAddPaymentMethod = vi.fn();
		const wrapper = mountPortal({
			section: "payment-methods",
			onMakeDefaultPaymentMethod,
			onRemovePaymentMethod,
			onAddPaymentMethod,
		});
		const rows = wrapper.findAll(".senly-customer-portal__method");
		expect(rows[0]!.text()).toContain("Default");
		expect(rows[0]!.text()).not.toContain("Remove");

		await rows[1]!
			.findAll("button")
			.find((button) => button.text() === "Make default")!
			.trigger("click");
		expect(onMakeDefaultPaymentMethod).toHaveBeenCalledWith("pm_2");

		await rows[1]!
			.findAll("button")
			.find((button) => button.text() === "Remove")!
			.trigger("click");
		await flushPromises();
		expect(onRemovePaymentMethod).not.toHaveBeenCalled();
		dialogButton("Remove").click();
		await flushPromises();
		expect(onRemovePaymentMethod).toHaveBeenCalledWith("pm_2");

		await wrapper.get(".senly-customer-portal__add").trigger("click");
		expect(onAddPaymentMethod).toHaveBeenCalledTimes(1);
	});

	it("keeps the mobile money add action out of a stablecoin-only portal", () => {
		const wrapper = mountPortal({
			section: "payment-methods",
			paymentMethods: [],
			stablecoins: { assets: ["USDC"], networks: ["Solana"] },
			onAddPaymentMethod: vi.fn(),
		});
		expect(wrapper.text()).toContain("USDC");
		expect(wrapper.text()).not.toContain("Add payment method");
	});

	it("falls back to update for adding a method", async () => {
		const onUpdatePaymentMethod = vi.fn();
		const wrapper = mountPortal({
			paymentMethods: [],
			onUpdatePaymentMethod,
		});
		const add = wrapper
			.findAll("button")
			.find((button) => button.text() === "Add payment method")!;
		await add.trigger("click");
		expect(onUpdatePaymentMethod).toHaveBeenCalledWith();
	});

	it("collapses the plan comparison", async () => {
		const wrapper = mountPortal({ section: "plans" });
		const toggle = wrapper.get(".senly-customer-portal__compare-toggle");
		expect(toggle.attributes("aria-expanded")).toBe("true");
		await toggle.trigger("click");
		expect(toggle.attributes("aria-expanded")).toBe("false");
		expect(
			wrapper.get(".senly-customer-portal__compare-body").attributes("inert"),
		).toBeDefined();
	});

	it("rolls numeric amounts and passes other nodes through", () => {
		const wrapper = mountPortal({
			upcomingInvoice: {
				date: "1 Nov",
				amount: 3700,
				lines: [{ label: "Overage", amount: h("em", "custom") }],
			},
		});
		const nextInvoiceFact = wrapper
			.findAll(".senly-customer-portal__fact")
			.find(
				(fact) =>
					fact.get("dt").text() === defaultCustomerPortalLabels.nextInvoice,
			);
		expect(nextInvoiceFact?.find("number-flow-vue").exists()).toBe(true);
		const lines = wrapper.findAll(".senly-customer-portal__line");
		expect(lines[0]!.get("dd").html()).toBe("<dd><em>custom</em></dd>");
	});

	it("drops the period after a text plan price, in the row and the checkout", () => {
		const wrapper = mountPortal({
			section: "plans",
			plans: [
				...plans,
				{
					id: "enterprise",
					name: "Enterprise",
					price: { monthly: "Custom" },
					features: [],
				},
			],
			checkoutPlanId: "enterprise",
		});
		const rows = wrapper.findAll(".senly-customer-portal__plan-row-price");
		const period = (row: Pick<DOMWrapper<Element>, "find">) =>
			row.find(".senly-customer-portal__muted");

		expect(rows.map((row) => period(row).exists())).toEqual([
			true,
			true,
			false,
		]);
		expect(period(rows[0]!).text()).toBe("/ month");
		expect(rows[2]!.text()).toContain("Custom");
		expect(
			period(
				wrapper.get(".senly-customer-portal__summary-row--plan dd"),
			).exists(),
		).toBe(false);
	});

	it("shows one balance line per currency and pays an invoice with a saved method as the first row via client.pay", async () => {
		const pay = vi.fn(contract.approve);
		const client = createCheckoutClient(contract.client(pay));
		const invoiceCheckout = vi.fn(async () => client);
		const wrapper = mountPortal({
			balances: contract.balances,
			invoiceCheckout,
		});

		const balanceFact = wrapper
			.findAll(".senly-customer-portal__fact")
			.find(
				(fact) =>
					fact.get("dt").text() === defaultCustomerPortalLabels.balances,
			);
		expect(
			(balanceFact?.findAll("dd") ?? []).map((line) => line.text()),
		).toEqual(contract.balanceLines);

		await wrapper
			.get("[aria-label='Pay now, invoice INV-002']")
			.trigger("click");
		await flushPromises();
		expect(invoiceCheckout).toHaveBeenCalledWith("in_2");

		const radios = wrapper.findAll<HTMLInputElement>(
			'.senly-checkout__methods input[type="radio"]',
		);
		expect(radios[0]?.element.value).toBe(contract.methodId);
		expect(radios[0]?.element.checked).toBe(true);

		const destroySpy = vi.spyOn(client, "destroy");
		await wrapper.get(".senly-checkout form").trigger("submit");
		await flushPromises();
		expect(pay).toHaveBeenCalledTimes(1);
		expect(pay).toHaveBeenCalledWith(
			expect.objectContaining({
				idempotencyKey: expect.any(String),
				selection: { id: contract.methodId },
			}),
			expect.any(AbortSignal),
		);
		await wrapper.get("[aria-label='Close checkout']").trigger("click");
		await flushPromises();
		expect(destroySpy).toHaveBeenCalledTimes(1);
	});

	it("forwards wallets to the embedded invoice Checkout for stablecoin payment", async () => {
		vi.useFakeTimers();
		try {
			const connector = simulatedConnector({
				wallets: [SIMULATED_INJECTED_WALLET],
			});
			const client = createCheckoutClient({
				transport: simulatedTransport(),
			});
			const wrapper = mountPortal({
				paymentMethod: undefined,
				paymentMethods: [],
				invoiceCheckout: async () => client,
				wallets: [simulatedFamilyClient(connector)],
			});

			await wrapper
				.get("[aria-label='Pay now, invoice INV-002']")
				.trigger("click");
			await flushPromises();
			await vi.advanceTimersByTimeAsync(100);
			await flushPromises();

			const submit = wrapper
				.findAll("button")
				.find((button) => button.text().includes("Continue"));
			expect(submit).toBeDefined();
			await submit?.trigger("click");
			await vi.advanceTimersByTimeAsync(350);
			await flushPromises();

			const connectButton = wrapper
				.findAll("button")
				.find((button) => button.text().includes("Connect wallet"));
			expect(connectButton).toBeDefined();
			await connectButton?.trigger("click");
			await vi.advanceTimersByTimeAsync(500);
			await flushPromises();

			expect(wrapper.text()).toContain(SIMULATED_INJECTED_WALLET.name);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("CustomerPortal with a client", () => {
	const portalData: CustomerPortalData = {
		customer: { name: "Wanjiru Kamau", email: "wanjiru@example.com" },
		subscription: {
			id: "sub_1",
			planName: "Growth",
			status: "active",
			amount: "KES 3,000",
			interval: "month",
			intervalCount: 3,
			collection: "automatic",
			paymentMethodId: null,
		},
		paymentMethods: [
			{ id: "pm_1", label: "M-Pesa", isDefault: true },
			{ id: "pm_2", label: "T-Kash" },
		],
		invoices: [],
		balances: [],
		merchantName: "Duka Online",
	};

	const fakeClient = (initial: CustomerPortalClientSnapshot) => {
		let snapshot = initial;
		const listeners = new Set<() => void>();
		const client: CustomerPortalClient = {
			getSnapshot: () => snapshot,
			subscribe: (listener) => {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
			refresh: vi.fn(async () => {}),
			invoicePdfUrl: (id) => `https://api.example.com/invoices/${id}.pdf`,
			invoiceCheckout: vi.fn(() =>
				Promise.reject(new Error("No invoice checkout in this test")),
			),
			changePlan: vi.fn(async () => {}),
			cancelSubscription: vi.fn(async () => {}),
			resumeSubscription: vi.fn(async () => {}),
			makeDefaultPaymentMethod: vi.fn(async () => {}),
			addPaymentMethod: vi.fn(async () => {}),
			dismissMethodConfirmation: vi.fn(() => {}),
			destroy: () => {},
		};
		const emit = (next: CustomerPortalClientSnapshot) => {
			snapshot = next;
			for (const listener of listeners) listener();
		};
		return { client, emit, listeners };
	};

	const mountClient = (client: CustomerPortalClient) =>
		attach(
			mount(CustomerPortal, { props: { client }, attachTo: document.body }),
		);

	const idle = { pending: null, actionError: null, methodConfirmation: null };

	it("requires a fresh confirmation when the session switches subscriptions", async () => {
		const planChanges = [
			{
				priceId: "price_team",
				kind: "upgrade" as const,
				name: "Team",
				amount: "KES 4,000",
				effectiveOn: null,
			},
		];
		const ready = (id: string): CustomerPortalClientSnapshot => ({
			status: "ready",
			data: {
				...portalData,
				subscription: {
					...portalData.subscription!,
					id,
					planChanges,
				},
			},
			...idle,
		});
		const { client, emit } = fakeClient(ready("sub_1"));
		const wrapper = mountClient(client);
		const trigger = (label: string) =>
			wrapper
				.findAll("button")
				.find((button) => button.text() === label)!
				.trigger("click");
		await trigger("Change plan");
		await wrapper.get('[aria-label="Upgrade to Team"]').trigger("click");
		expect(wrapper.text()).toContain("Confirm upgrade");
		await trigger("Cancel subscription");
		await flushPromises();
		expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
		emit(ready("sub_2"));
		await flushPromises();
		expect(document.querySelector('[role="alertdialog"]')).toBeNull();
		expect(wrapper.text()).not.toContain("Confirm upgrade");
		expect(client.cancelSubscription).not.toHaveBeenCalled();
		expect(client.changePlan).not.toHaveBeenCalled();
	});

	it("uses the merchant's timing and confirmation labels before and after scheduling", async () => {
		const change = {
			priceId: "price_starter",
			name: "Starter",
			kind: "downgrade" as const,
			amount: "KES 1,000",
			effectiveOn: "1 mars",
		};
		const { client, emit } = fakeClient({
			status: "ready",
			data: {
				...portalData,
				subscription: { ...portalData.subscription!, planChanges: [change] },
			},
			...idle,
		});
		const wrapper = mountClient(client);
		await wrapper.setProps({
			labels: {
				planChangeLater: "À partir du {date}",
				confirmDowngrade: "Confirmer la réduction",
				planReviewBack: "Retour",
				scheduledPlanNote: "Le {date} · {plan} · {amount} {period}",
				perMonths: "pour {count} mois",
			},
		});
		await wrapper
			.findAll("button")
			.find((button) => button.text() === "Change plan")!
			.trigger("click");
		await wrapper.get('[aria-label="Downgrade to Starter"]').trigger("click");
		expect(wrapper.text()).toContain("À partir du 1 mars");
		expect(wrapper.text()).toContain("Confirmer la réduction");
		expect(wrapper.text()).toContain("Retour");
		emit({
			status: "ready",
			data: {
				...portalData,
				subscription: { ...portalData.subscription!, scheduledPlan: change },
			},
			...idle,
		});
		await flushPromises();
		expect(wrapper.text()).toContain(
			"Le 1 mars · Starter · KES 1,000 pour 3 mois",
		);
	});

	it("discards an invoice checkout that resolves after the client changes", async () => {
		const ready: CustomerPortalClientSnapshot = {
			status: "ready",
			data: {
				...portalData,
				invoices: [
					{
						id: "in_1",
						number: "INV-1",
						date: "1 Jan",
						amount: "KES 3,000",
						status: "open",
					},
				],
			},
			...idle,
		};
		const first = fakeClient(ready);
		const second = fakeClient(ready);
		const checkout = createCheckoutClient(contract.client(contract.approve));
		const destroy = vi.spyOn(checkout, "destroy");
		const result = Promise.withResolvers<typeof checkout>();
		first.client.invoiceCheckout = () => result.promise;
		const wrapper = mountClient(first.client);
		await wrapper.get("[aria-label='Pay now, invoice INV-1']").trigger("click");
		await wrapper.setProps({ client: second.client });
		result.resolve(checkout);
		await flushPromises();
		expect(destroy).toHaveBeenCalledTimes(1);
		expect(wrapper.find(".senly-checkout").exists()).toBe(false);
	});

	it("shows the loading message until the session loads, then the data", async () => {
		const { client, emit } = fakeClient({
			status: "loading",
			data: null,
			...idle,
		});
		const wrapper = mountClient(client);
		expect(wrapper.get("[role='status']").text()).toBe(
			defaultCustomerPortalLabels.portalLoadingMessage,
		);

		emit({ status: "ready", data: portalData, ...idle });
		await nextTick();
		expect(wrapper.find("[role='status']").exists()).toBe(false);
		expect(wrapper.get(".senly-customer-portal__plan-name").text()).toBe(
			"Growth",
		);
		expect(wrapper.text()).toContain("/ 3 months");
		expect(wrapper.text()).toContain("Wanjiru Kamau");
	});

	it("keeps keyboard focus through a pending cancellation and its completion", async () => {
		const ready = { status: "ready", data: portalData, ...idle } as const;
		const { client, emit } = fakeClient(ready);
		client.cancelSubscription = async (id) =>
			emit({ ...ready, pending: { action: "cancel", id } });
		const wrapper = mountClient(client);
		const trigger = wrapper
			.findAll("button")
			.find((item) => item.text() === "Cancel subscription")!;
		await trigger.trigger("click");
		await flushPromises();
		const dialog = document.querySelector('[role="alertdialog"]')!;
		[...dialog.querySelectorAll("button")]
			.find((item) => item.textContent === "Cancel subscription")!
			.click();
		await flushPromises();
		expect(document.activeElement === trigger.element).toBe(true);
		trigger.element.click();
		await flushPromises();
		expect(document.querySelector('[role="alertdialog"]')).toBeNull();
		emit({
			...ready,
			data: {
				...portalData,
				subscription: { ...portalData.subscription!, cancelAtPeriodEnd: true },
			},
		});
		await flushPromises();
		expect(document.activeElement?.textContent).toBe("Overview");
	});

	it("shows the expired message for an expired session", () => {
		const { client } = fakeClient({ status: "expired", data: null, ...idle });
		const wrapper = mountClient(client);
		expect(wrapper.get("[role='status']").text()).toBe(
			defaultCustomerPortalLabels.portalExpiredMessage,
		);
	});

	it("retries a failed load through the client", async () => {
		const { client } = fakeClient({ status: "error", data: null, ...idle });
		const wrapper = mountClient(client);
		const retry = wrapper
			.findAll("button")
			.find(
				(button) =>
					button.text() === defaultCustomerPortalLabels.portalRetryLabel,
			)!;
		await retry.trigger("click");
		expect(client.refresh).toHaveBeenCalledTimes(1);
	});

	it("makes a payment method default through the client and marks it busy while pending", async () => {
		const { client, emit } = fakeClient({
			status: "ready",
			data: portalData,
			...idle,
		});
		const wrapper = mountClient(client);
		await navButton(
			wrapper,
			defaultCustomerPortalLabels.paymentMethods,
		).trigger("click");
		const makeDefault = () =>
			wrapper
				.findAll("button")
				.find(
					(button) => button.text() === defaultCustomerPortalLabels.makeDefault,
				)!;
		await makeDefault().trigger("click");
		expect(client.makeDefaultPaymentMethod).toHaveBeenCalledWith("pm_2");

		emit({
			status: "ready",
			data: portalData,
			pending: { action: "make_default", id: "pm_2" },
			actionError: "The payment method could not be updated.",
			methodConfirmation: null,
		});
		await nextTick();
		expect(makeDefault().attributes("aria-busy")).toBe("true");
		expect(makeDefault().attributes("disabled")).toBeDefined();
		expect(wrapper.get("[role='alert']").text()).toBe(
			"The payment method could not be updated.",
		);
	});

	it("titles the portal with the merchant name", async () => {
		const { client, emit } = fakeClient({
			status: "loading",
			data: null,
			...idle,
		});
		const wrapper = mountClient(client);
		expect(wrapper.get(".senly-customer-portal__title").text()).toBe(
			CUSTOMER_PORTAL_DEFAULTS.title,
		);
		emit({ status: "ready", data: portalData, ...idle });
		await nextTick();
		expect(wrapper.get(".senly-customer-portal__title").text()).toBe(
			"Duka Online",
		);
	});

	it("shows how to request a mobile money prompt for a renewal", () => {
		const { client } = fakeClient({
			status: "ready",
			data: {
				...portalData,
				subscription: {
					...portalData.subscription!,
					renewsOn: "Feb 1, 2027",
					nextChargeOn: "Feb 1, 2027",
					paymentMethodId: "pm_1",
				},
				paymentMethods: [
					{
						id: "pm_1",
						label: "M-Pesa",
						detail: "+2547****678",
						isDefault: true,
					},
				],
			},
			...idle,
		});
		const wrapper = mountClient(client);
		expect(wrapper.text()).toContain(
			"Invoice email on Feb 1, 2027 for KES 3,000. Select Pay at checkout to send the M-Pesa prompt to +2547****678.",
		);
		expect(wrapper.text()).not.toContain("Renews on");
	});

	it("adds an M-Pesa number through the client", async () => {
		const { client, emit } = fakeClient({
			status: "ready",
			data: portalData,
			...idle,
		});
		const wrapper = mountClient(client);
		await navButton(
			wrapper,
			defaultCustomerPortalLabels.paymentMethods,
		).trigger("click");
		const button = (label: string) =>
			wrapper
				.findAll("button")
				.find((candidate) => candidate.text() === label)!;
		await button(defaultCustomerPortalLabels.addNumber).trigger("click");
		const input = wrapper.get("input[type='tel']");
		expect(document.activeElement).toBe(input.element);

		await input.setValue("12");
		await wrapper.get("form").trigger("submit");
		expect(input.attributes("aria-invalid")).toBe("true");
		const errorId = input.attributes("aria-describedby")!;
		expect(wrapper.get(`[id='${errorId}']`).text()).not.toBe("");
		expect(client.addPaymentMethod).not.toHaveBeenCalled();

		await input.setValue("0712345678");
		await wrapper.get("form").trigger("submit");
		expect(client.addPaymentMethod).toHaveBeenCalledWith("0712345678");

		emit({
			status: "ready",
			data: portalData,
			...idle,
			methodConfirmation: {
				status: "awaiting_approval",
				phone: "+2547****678",
				amount: "KES 1",
			},
		});
		await nextTick();
		expect(wrapper.find("form").exists()).toBe(false);
		expect(
			wrapper.get(".senly-customer-portal__add-method-status").text(),
		).toBe("Approve the KES 1 prompt on +2547****678 to save the number");
	});

	it("stops listening to the client on unmount", () => {
		const { client, listeners } = fakeClient({
			status: "loading",
			data: null,
			...idle,
		});
		const wrapper = mountClient(client);
		expect(listeners.size).toBe(1);
		wrapper.unmount();
		wrappers.splice(wrappers.indexOf(wrapper), 1);
		expect(listeners.size).toBe(0);
	});
});
