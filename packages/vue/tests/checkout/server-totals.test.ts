import {
	CHECKOUT_DEFAULTS,
	type CheckoutClient,
	type CheckoutPaymentOption,
	type CheckoutSessionTotals,
	type CheckoutTransport,
	createCheckoutClient,
} from "@senly/billing-core";
import NumberFlowLite from "@senly/billing-core/number-flow";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { h, type VNode } from "vue";

import {
	Checkout,
	type CheckoutDiscount,
	type CheckoutLineItemImages,
} from "../../src/components/checkout";

const OPTIONS: readonly CheckoutPaymentOption[] = [
	{
		type: "mobile_money",
		currency: "KES",
		networks: [{ id: "mpesa", name: "M-Pesa", payWithReference: false }],
	},
];

const TOTALS: CheckoutSessionTotals = {
	currency: "KES",
	subtotal: 150_000,
	discount: 0,
	tax: 0,
	total: 150_000,
	lineItems: [
		{
			priceId: "price_1",
			description: "Server Plan",
			quantity: 1,
			unitAmount: 150_000,
			amount: 150_000,
			discountAmount: 0,
			taxAmount: 0,
		},
	],
};

const HOST = {
	price: "HOST PRICE",
	total: "HOST TOTAL",
	items: [{ name: "Host item", amount: "HOST ITEM" }],
	summary: [{ label: "Host row", value: "HOST ROW" }],
};

let client: CheckoutClient | null = null;

afterEach(() => {
	client?.destroy();
	client = null;
	document.body.innerHTML = "";
});

async function renderWithClient(
	paymentOptions: CheckoutTransport["paymentOptions"],
	extra: {
		lineItemImages?: CheckoutLineItemImages<VNode>;
		discount?: CheckoutDiscount;
	} = {},
) {
	client = createCheckoutClient({
		transport: {
			paymentOptions,
			switchCurrency: async () => {},
			pay: async () => ({ nextAction: { type: "approve_on_phone" } }),
			attempt: async () => null,
			reportTransaction: async () => {},
		},
	});
	const wrapper = mount(Checkout, {
		props: { client, ...HOST, ...extra },
		attachTo: document.body,
	});
	await flushPromises();
	return wrapper;
}

function expectNoHostOrder(text: string) {
	for (const value of ["HOST PRICE", "HOST TOTAL", "Host item", "Host row"]) {
		expect(text).not.toContain(value);
	}
}

describe("Checkout order with a client", () => {
	it("shows a loading skeleton and none of the host's order until the server totals arrive", async () => {
		const wrapper = await renderWithClient(() => new Promise(() => {}));
		expectNoHostOrder(wrapper.text());
		expect(
			wrapper.find(".senly-checkout__headline").attributes("aria-busy"),
		).toBe("true");
		expect(wrapper.find(".senly-checkout__title").text()).toBe(
			CHECKOUT_DEFAULTS.orderTitle,
		);
		expect(
			wrapper
				.findAll('[role="status"]')
				.some(
					(status) => status.text() === CHECKOUT_DEFAULTS.totalsLoadingMessage,
				),
		).toBe(true);
		expect(wrapper.find(".senly-checkout__price").exists()).toBe(false);
		expect(wrapper.findAll(".senly-checkout__row[data-skeleton]")).toHaveLength(
			2,
		);
		expect(wrapper.find(".senly-checkout__merchant").exists()).toBe(false);
	});

	it("shows only the server's totals once they arrive", async () => {
		const setData = vi.spyOn(NumberFlowLite.prototype, "data", "set");
		try {
			const wrapper = await renderWithClient(async () => ({
				currency: "KES",
				options: OPTIONS,
				totals: TOTALS,
			}));
			expectNoHostOrder(wrapper.text());
			expect(wrapper.find(".senly-checkout__title").text()).toBe("Server Plan");
			expect(wrapper.find(".senly-checkout__item-name").text()).toBe(
				"Server Plan",
			);
			expect(
				wrapper.find(".senly-checkout__headline").attributes("aria-busy"),
			).toBeUndefined();
			expect(wrapper.text()).not.toContain(
				CHECKOUT_DEFAULTS.totalsLoadingMessage,
			);
			expect(wrapper.find("[data-skeleton]").exists()).toBe(false);
			const rendered = setData.mock.calls.map(
				([arg]) => arg?.valueAsString ?? "",
			);
			expect(rendered.some((text) => text.includes("1,500"))).toBe(true);
		} finally {
			setData.mockRestore();
		}
	});

	it("pictures each server line item from lineItemImages by its price id", async () => {
		const wrapper = await renderWithClient(
			async () => ({ currency: "KES", options: OPTIONS, totals: TOTALS }),
			{
				lineItemImages: {
					price_1: h("img", { src: "/server-plan.png", alt: "" }),
					price_unused: h("img", { src: "/unused.png", alt: "" }),
				},
			},
		);
		const thumbs = wrapper.findAll(".senly-checkout__thumb img");
		expect(thumbs.map((thumb) => thumb.attributes("src"))).toEqual([
			"/server-plan.png",
		]);
		expect(
			wrapper.find(".senly-checkout__summary").attributes("data-thumbs"),
		).toBe("");
	});

	it("never shows the host's discount amount, only its code", async () => {
		const setData = vi.spyOn(NumberFlowLite.prototype, "data", "set");
		try {
			const wrapper = await renderWithClient(
				async () => ({ currency: "KES", options: OPTIONS, totals: TOTALS }),
				{ discount: { code: "LAUNCH20", amount: 777 } },
			);
			expect(wrapper.find(".senly-checkout__discount").text()).toContain(
				"LAUNCH20",
			);
			expect(wrapper.find(".senly-checkout__discount-amount").text()).toBe("");
			expect(wrapper.text()).not.toContain("777");
			const rendered = setData.mock.calls.map(
				([arg]) => arg?.valueAsString ?? "",
			);
			expect(rendered.some((text) => text.includes("777"))).toBe(false);
			expect(rendered.some((text) => text.includes("1,500"))).toBe(true);
		} finally {
			setData.mockRestore();
		}
	});

	it.each([
		["loading the options fails", () => Promise.reject(new Error("offline"))],
		[
			"the server sends no totals",
			async () => ({ currency: "KES", options: OPTIONS }),
		],
	])(
		"says the total is unavailable when %s",
		async (_, paymentOptions: CheckoutTransport["paymentOptions"]) => {
			const wrapper = await renderWithClient(paymentOptions);
			expectNoHostOrder(wrapper.text());
			expect(
				wrapper.find('.senly-checkout__description[role="status"]').text(),
			).toBe(CHECKOUT_DEFAULTS.totalsUnavailableMessage);
			expect(wrapper.find(".senly-checkout__price").exists()).toBe(false);
			expect(wrapper.find("[data-skeleton]").exists()).toBe(false);
			expect(
				wrapper.find(".senly-checkout__headline").attributes("aria-busy"),
			).toBeUndefined();
		},
	);
});

describe("Checkout order without a client", () => {
	it("shows the host's merchant, product, price, items and summary", () => {
		const wrapper = mount(Checkout, {
			props: {
				merchant: { name: "Acme" },
				product: { name: "Pro plan" },
				...HOST,
			},
		});
		const text = wrapper.text();
		for (const value of [
			"Acme",
			"Pro plan",
			"HOST PRICE",
			"Host item",
			"Host row",
		]) {
			expect(text).toContain(value);
		}
		expect(text).not.toContain(CHECKOUT_DEFAULTS.totalsLoadingMessage);
		expect(text).not.toContain(CHECKOUT_DEFAULTS.totalsUnavailableMessage);
	});
});
