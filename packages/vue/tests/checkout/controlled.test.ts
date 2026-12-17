import { DEFAULT_NETWORKS } from "@senly/billing-core";
import type { VueWrapper } from "@vue/test-utils";
import { flushPromises, mount } from "@vue/test-utils";
import { SelectRoot } from "reka-ui";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Component } from "vue";
import { h, ref } from "vue";

import { Checkout, PrepaidCredits } from "../../src/components/checkout";
import type {
	CheckoutPaymentMethod,
	CheckoutProps,
	PrepaidCreditsProps,
} from "../../src/components/checkout";

const networks = [...DEFAULT_NETWORKS, { id: "t-kash", label: "T-Kash" }];

const base: CheckoutProps = {
	merchant: { name: "Acme" },
	product: { name: "Pro plan" },
	price: "KES 4,900",
	total: "KES 4,900",
	onApplyDiscount: () => {},
};

afterEach(() => {
	document.body.innerHTML = "";
});

function mountWithModel<Value>(
	component: Component,
	props: CheckoutProps | PrepaidCreditsProps,
	prop: string,
	initial: Value,
) {
	const model = ref(initial);
	const wrapper = mount(
		{
			render: () =>
				h(component, {
					...props,
					[prop]: model.value,
					[`onUpdate:${prop}`]: (next: Value) => {
						model.value = next;
					},
				}),
		},
		{ attachTo: document.body },
	);
	return { wrapper, model };
}

describe("Checkout controlled text fields", () => {
	it.each([
		["email", "defaultEmail", "email-change", 'input[type="email"]'],
		[
			"firstName",
			"defaultFirstName",
			"first-name-change",
			'input[autocomplete="given-name"]',
		],
		[
			"lastName",
			"defaultLastName",
			"last-name-change",
			'input[autocomplete="family-name"]',
		],
		[
			"phoneNumber",
			"defaultPhoneNumber",
			"phone-number-change",
			'input[type="tel"]',
		],
		[
			"discountCode",
			"defaultDiscountCode",
			"discount-code-change",
			".senly-checkout__input--discount",
		],
	])("%s", async (prop, defaultProp, changeEvent, selector) => {
		const fixed = mount(Checkout, {
			props: { ...base, [prop]: "fixed" },
			attachTo: document.body,
		});
		const fixedInput = fixed.find<HTMLInputElement>(selector);
		await fixedInput.setValue("typed");
		await flushPromises();
		expect(fixed.emitted(`update:${prop}`)).toEqual([["typed"]]);
		expect(fixed.emitted(changeEvent)).toEqual([["typed"]]);
		expect(fixedInput.element.value).toBe("fixed");

		const { wrapper, model } = mountWithModel(Checkout, base, prop, "start");
		const boundInput = wrapper.find<HTMLInputElement>(selector);
		await boundInput.setValue("typed");
		await flushPromises();
		expect(model.value).toBe("typed");
		expect(boundInput.element.value).toBe("typed");
		model.value = "from parent";
		await flushPromises();
		expect(boundInput.element.value).toBe("from parent");

		const free = mount(Checkout, {
			props: { ...base, [defaultProp]: "seed" },
			attachTo: document.body,
		});
		const freeInput = free.find<HTMLInputElement>(selector);
		expect(freeInput.element.value).toBe("seed");
		await freeInput.setValue("typed");
		await flushPromises();
		expect(freeInput.element.value).toBe("typed");
		expect(free.emitted(`update:${prop}`)).toEqual([["typed"]]);
	});
});

describe("Checkout controlled choices", () => {
	const paymentMethods: CheckoutPaymentMethod[] = [
		{ id: "phone", kind: "mobile-money", label: "Mobile money" },
		{ id: "till", kind: "mobile-money", label: "Till number" },
	];
	const selected = (wrapper: VueWrapper) =>
		wrapper
			.findAll<HTMLInputElement>(".senly-checkout__method-radio")
			.map((radio) => radio.element.checked);

	it("paymentMethod", async () => {
		const fixed = mount(Checkout, {
			props: { ...base, paymentMethods, paymentMethod: "phone" },
			attachTo: document.body,
		});
		await fixed.findAll(".senly-checkout__method-radio")[1]!.setValue(true);
		await flushPromises();
		expect(fixed.emitted("update:paymentMethod")).toEqual([["till"]]);
		expect(fixed.emitted("payment-method-change")).toEqual([["till"]]);
		expect(selected(fixed)).toEqual([true, false]);

		const { wrapper, model } = mountWithModel(
			Checkout,
			{ ...base, paymentMethods },
			"paymentMethod",
			"phone",
		);
		await wrapper.findAll(".senly-checkout__method-radio")[1]!.setValue(true);
		await flushPromises();
		expect(model.value).toBe("till");
		expect(selected(wrapper)).toEqual([false, true]);

		const free = mount(Checkout, {
			props: { ...base, paymentMethods, defaultPaymentMethod: "till" },
			attachTo: document.body,
		});
		expect(selected(free)).toEqual([false, true]);
		await free.findAll(".senly-checkout__method-radio")[0]!.setValue(true);
		await flushPromises();
		expect(selected(free)).toEqual([true, false]);
	});

	it("network", async () => {
		const value = (wrapper: VueWrapper) =>
			wrapper.find(".senly-checkout__select-value").text();
		const choose = async (wrapper: VueWrapper, id: string) => {
			wrapper.findComponent(SelectRoot).vm.$emit("update:modelValue", id);
			await flushPromises();
		};
		const withNetworks: CheckoutProps = {
			...base,
			paymentMethods: [
				{ id: "phone", kind: "mobile-money", label: "Mobile money", networks },
			],
		};

		const fixed = mount(Checkout, {
			props: { ...withNetworks, network: "t-kash" },
			attachTo: document.body,
		});
		await choose(fixed, "mpesa");
		expect(fixed.emitted("update:network")).toEqual([["mpesa"]]);
		expect(fixed.emitted("network-change")).toEqual([["mpesa"]]);
		expect(value(fixed)).toBe("T-Kash");

		const { wrapper, model } = mountWithModel(
			Checkout,
			withNetworks,
			"network",
			"t-kash",
		);
		await choose(wrapper, "mpesa");
		expect(model.value).toBe("mpesa");
		expect(value(wrapper)).toBe("M-Pesa");

		const free = mount(Checkout, {
			props: { ...withNetworks, defaultNetwork: "mpesa" },
			attachTo: document.body,
		});
		expect(value(free)).toBe("M-Pesa");
		await choose(free, "t-kash");
		expect(value(free)).toBe("T-Kash");
	});

	it("discountOpen", async () => {
		const expanded = (wrapper: VueWrapper) =>
			wrapper
				.find(".senly-checkout__discount-toggle")
				.attributes("aria-expanded");

		const onDiscountOpenChange = vi.fn();
		const fixed = mount(Checkout, {
			props: { ...base, discountOpen: false, onDiscountOpenChange },
			attachTo: document.body,
		});
		await fixed.find(".senly-checkout__discount-toggle").trigger("click");
		expect(fixed.emitted("update:discountOpen")).toEqual([[true]]);
		expect(onDiscountOpenChange).toHaveBeenCalledWith(true);
		expect(expanded(fixed)).toBe("false");

		const { wrapper, model } = mountWithModel(
			Checkout,
			base,
			"discountOpen",
			false,
		);
		await wrapper.find(".senly-checkout__discount-toggle").trigger("click");
		expect(model.value).toBe(true);
		expect(expanded(wrapper)).toBe("true");

		const free = mount(Checkout, { props: base, attachTo: document.body });
		await free.find(".senly-checkout__discount-toggle").trigger("click");
		expect(expanded(free)).toBe("true");
	});
});

describe("PrepaidCredits controlled props", () => {
	const prepaid = { balance: 1200, networks };

	it("phoneNumber", async () => {
		const fixed = mount(PrepaidCredits, {
			props: { ...prepaid, phoneNumber: "0700" },
			attachTo: document.body,
		});
		const fixedInput = fixed.find<HTMLInputElement>('input[type="tel"]');
		await fixedInput.setValue("0711");
		await flushPromises();
		expect(fixed.emitted("update:phoneNumber")).toEqual([["0711"]]);
		expect(fixed.emitted("phone-number-change")).toEqual([["0711"]]);
		expect(fixedInput.element.value).toBe("0700");

		const { wrapper, model } = mountWithModel(
			PrepaidCredits,
			prepaid,
			"phoneNumber",
			"0700",
		);
		const boundInput = wrapper.find<HTMLInputElement>('input[type="tel"]');
		await boundInput.setValue("0711");
		await flushPromises();
		expect(model.value).toBe("0711");
		expect(boundInput.element.value).toBe("0711");

		const free = mount(PrepaidCredits, {
			props: { ...prepaid, defaultPhoneNumber: "0722" },
			attachTo: document.body,
		});
		const freeInput = free.find<HTMLInputElement>('input[type="tel"]');
		expect(freeInput.element.value).toBe("0722");
		await freeInput.setValue("0733");
		await flushPromises();
		expect(freeInput.element.value).toBe("0733");
	});

	it("network", async () => {
		const value = (wrapper: VueWrapper) =>
			wrapper.find(".senly-prepaid-credits__select-value").text();
		const choose = async (wrapper: VueWrapper, id: string) => {
			wrapper.findComponent(SelectRoot).vm.$emit("update:modelValue", id);
			await flushPromises();
		};

		const fixed = mount(PrepaidCredits, {
			props: { ...prepaid, network: "mpesa" },
			attachTo: document.body,
		});
		await choose(fixed, "t-kash");
		expect(fixed.emitted("update:network")).toEqual([["t-kash"]]);
		expect(fixed.emitted("network-change")).toEqual([["t-kash"]]);
		expect(value(fixed)).toBe("M-Pesa");

		const { wrapper, model } = mountWithModel(
			PrepaidCredits,
			prepaid,
			"network",
			"mpesa",
		);
		await choose(wrapper, "t-kash");
		expect(model.value).toBe("t-kash");
		expect(value(wrapper)).toBe("T-Kash");

		const free = mount(PrepaidCredits, {
			props: { ...prepaid, defaultNetwork: "mpesa" },
			attachTo: document.body,
		});
		expect(value(free)).toBe("M-Pesa");
		await choose(free, "t-kash");
		expect(value(free)).toBe("T-Kash");
	});
});
