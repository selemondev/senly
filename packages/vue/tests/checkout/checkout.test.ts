import {
	CHECKOUT_DEFAULTS,
	CHECKOUT_RECEIPT_DELAY_MS,
	CHECKOUT_RECEIPT_EXIT_MS,
} from "@senly/billing-core";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { h, nextTick } from "vue";

import { Checkout } from "../../src/components/checkout";
import type { CheckoutProps } from "../../src/components/checkout";

const base: CheckoutProps = {
	merchant: { name: "Acme" },
	product: { name: "Pro plan" },
	price: "KES 4,900",
	total: "KES 4,900",
	summary: [{ label: "Total", value: "KES 4,900", emphasis: true }],
};

const filled = {
	defaultEmail: "ada@example.com",
	defaultFirstName: "Ada",
	defaultLastName: "Lovelace",
	defaultPhoneNumber: " 0712 345 678 ",
};

type Props = Extract<
	InstanceType<typeof Checkout>["$props"],
	{ client?: undefined }
>;

function render(props: Partial<Props> = {}) {
	return mount(Checkout, {
		props: { ...base, ...props },
		attachTo: document.body,
	});
}

afterEach(() => {
	vi.useRealTimers();
	document.body.innerHTML = "";
});

describe("Checkout", () => {
	it("shows each missing field's message, emits nothing, and clears a message on input", async () => {
		const wrapper = render();
		await wrapper.find("form").trigger("submit");
		const errors = wrapper.findAll(".senly-checkout__field-error");
		expect(errors.map((error) => error.text())).toEqual([
			CHECKOUT_DEFAULTS.emailRequiredMessage,
			CHECKOUT_DEFAULTS.firstNameRequiredMessage,
			CHECKOUT_DEFAULTS.lastNameRequiredMessage,
			CHECKOUT_DEFAULTS.requiredMessage,
		]);
		const email = wrapper.find('input[type="email"]');
		expect(email.attributes("aria-invalid")).toBe("true");
		expect(email.attributes("aria-describedby")).toBe(
			errors[0]!.attributes("id"),
		);
		expect(wrapper.emitted("pay")).toBeUndefined();

		await email.setValue("ada");
		expect(email.attributes("aria-invalid")).toBeUndefined();
		expect(wrapper.findAll(".senly-checkout__field-error")).toHaveLength(3);

		await wrapper.find("form").trigger("submit");
		expect(wrapper.find(".senly-checkout__field-error").text()).toBe(
			CHECKOUT_DEFAULTS.emailInvalidMessage,
		);
	});

	it("emits pay with the entered details and the chosen network", async () => {
		const wrapper = render({
			...filled,
			allowBusiness: true,
			defaultNetwork: "mpesa",
		});
		await wrapper.find('input[type="checkbox"]').setValue(true);
		await wrapper.find("form").trigger("submit");
		expect(wrapper.emitted("pay")).toEqual([
			[
				{
					email: "ada@example.com",
					firstName: "Ada",
					lastName: "Lovelace",
					phoneNumber: "+254712345678",
					business: true,
					paymentMethod: "mobile-money",
					network: "mpesa",
				},
			],
		]);
	});

	it("does not take a second payment while processing", async () => {
		const wrapper = render({ ...filled, status: "processing" });
		await wrapper.find("form").trigger("submit");
		expect(wrapper.emitted("pay")).toBeUndefined();
		expect(wrapper.find(".senly-checkout__pay").attributes("data-phase")).toBe(
			"pending",
		);
		const statusId = wrapper
			.find(".senly-checkout__pay")
			.attributes("aria-describedby")!;
		expect(wrapper.find(`#${CSS.escape(statusId)}`).text()).toBe(
			"Approve the payment on your phone (0712 ···678) Enter the M-Pesa PIN on the phone prompt. Checkout never asks for the PIN.",
		);
	});

	it("renders back, retry and discount controls only when their listeners are bound", async () => {
		const bare = render({ status: "failed" });
		expect(bare.find(".senly-checkout__back").exists()).toBe(false);
		expect(bare.find(".senly-checkout__retry").exists()).toBe(false);
		expect(bare.find(".senly-checkout__discount").exists()).toBe(false);

		const onBack = vi.fn();
		const onRetry = vi.fn();
		const wired = render({
			status: "failed",
			onBack,
			onRetry,
			onApplyDiscount: vi.fn(),
		});
		await wired.find(".senly-checkout__back").trigger("click");
		await wired.find(".senly-checkout__retry").trigger("click");
		expect(onBack).toHaveBeenCalledOnce();
		expect(onRetry).toHaveBeenCalledOnce();
		expect(wired.find(".senly-checkout__discount-toggle").exists()).toBe(true);
		expect(wired.find(".senly-checkout__failed").text()).toContain(
			CHECKOUT_DEFAULTS.failureMessage,
		);
	});

	it("opens the discount field, applies the trimmed code on Enter and closes on Escape", async () => {
		const onApplyDiscount = vi.fn();
		const wrapper = render({ onApplyDiscount });
		const toggle = wrapper.find(".senly-checkout__discount-toggle");
		expect(toggle.attributes("aria-expanded")).toBe("false");
		await toggle.trigger("click");
		expect(toggle.attributes("aria-expanded")).toBe("true");
		expect(wrapper.emitted("update:discountOpen")).toEqual([[true]]);
		const panel = wrapper.find(
			`#${CSS.escape(toggle.attributes("aria-controls")!)}`,
		);
		expect(panel.attributes("data-open")).toBe("");

		const input = wrapper.find(".senly-checkout__input--discount");
		const apply = wrapper.find(".senly-checkout__apply");
		expect(apply.attributes("disabled")).toBeDefined();
		await input.setValue("  SAVE10 ");
		expect(apply.attributes("disabled")).toBeUndefined();
		await input.trigger("keydown", { key: "Enter" });
		expect(onApplyDiscount).toHaveBeenCalledWith("SAVE10");

		await input.trigger("keydown", { key: "Escape" });
		expect(toggle.attributes("aria-expanded")).toBe("false");
		expect(panel.attributes("data-open")).toBeUndefined();
	});

	it("announces an applied code, closes the field and shows the chip; removing announces again", async () => {
		const onRemoveDiscount = vi.fn();
		const wrapper = render({
			onApplyDiscount: vi.fn(),
			onRemoveDiscount,
			discountOpen: true,
			discountCode: "SAVE10",
		});
		await wrapper.setProps({
			discount: { code: "SAVE10", amount: "-KES 490" },
		});
		await flushPromises();
		const status = wrapper.find(".senly-checkout__discount [role=status]");
		expect(status.text()).toBe(CHECKOUT_DEFAULTS.discountAppliedMessage);
		expect(wrapper.emitted("update:discountOpen")).toContainEqual([false]);
		expect(wrapper.emitted("update:discountCode")).toContainEqual([""]);
		expect(wrapper.find(".senly-checkout__chip-code").text()).toBe("SAVE10");
		expect(wrapper.find(".senly-checkout__discount-amount").text()).toBe(
			"-KES 490",
		);

		await wrapper.find(".senly-checkout__chip-remove").trigger("click");
		expect(onRemoveDiscount).toHaveBeenCalledOnce();
		await wrapper.setProps({ discount: undefined });
		await flushPromises();
		expect(status.text()).toBe(CHECKOUT_DEFAULTS.discountRemovedMessage);
		expect(wrapper.find(".senly-checkout__chip-code").text()).toBe("SAVE10");
	});

	it("reports the field closing once when a code applies with focus in the field", async () => {
		const wrapper = render({
			onApplyDiscount: vi.fn(),
			onRemoveDiscount: vi.fn(),
		});
		await wrapper.find(".senly-checkout__discount-toggle").trigger("click");
		const input = wrapper.find<HTMLInputElement>(
			".senly-checkout__input--discount",
		);
		input.element.focus();
		await input.setValue("SAVE10");
		await wrapper.setProps({
			discount: { code: "SAVE10", amount: "-KES 490" },
		});
		await flushPromises();
		expect(document.activeElement).toBe(
			wrapper.find(".senly-checkout__chip-remove").element,
		);
		expect(wrapper.emitted("update:discountOpen")).toEqual([[true], [false]]);
	});

	it("calls onRemoveDiscount without the click event", async () => {
		const onRemoveDiscount = vi.fn();
		const wrapper = render({
			onRemoveDiscount,
			discount: { code: "SAVE10", amount: "-KES 490" },
		});
		await wrapper.find(".senly-checkout__chip-remove").trigger("click");
		expect(onRemoveDiscount).toHaveBeenCalledWith();
	});

	it("keeps the last discount error in its collapsing row after it clears", async () => {
		const wrapper = render({ onApplyDiscount: vi.fn(), discountOpen: true });
		await wrapper.setProps({ discountError: "Expired." });
		const row = wrapper.find(".senly-checkout__discount-error");
		expect(
			wrapper
				.find(".senly-checkout__input--discount")
				.attributes("aria-invalid"),
		).toBe("true");
		await wrapper.setProps({ discountError: undefined });
		expect(row.text()).toBe("Expired.");
		expect(
			row.element.parentElement!.parentElement!.hasAttribute("data-open"),
		).toBe(false);
	});

	it("shows the PIN hint and a countdown while the phone prompt is pending", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
		const wrapper = mount(Checkout, {
			props: {
				...base,
				...filled,
				defaultNetwork: "mpesa",
				promptExpiresAt: "2026-01-01T00:02:00Z",
			},
			attachTo: document.body,
		});
		await wrapper.find("form").trigger("submit");
		await wrapper.setProps({ status: "processing" });
		expect(wrapper.find(".senly-checkout__approve-hint").text()).toBe(
			"Enter the M-Pesa PIN on the phone prompt. Checkout never asks for the PIN.",
		);
		expect(wrapper.find(".senly-checkout__approve-time").text()).toBe(
			"Time left to approve: 2:00",
		);
		vi.advanceTimersByTime(1000);
		await nextTick();
		expect(wrapper.find(".senly-checkout__approve-time").text()).toBe(
			"Time left to approve: 1:59",
		);
	});

	it("shows the receipt after the pay animation, then fades it out when the status resets", async () => {
		vi.useFakeTimers();
		const onContinue = vi.fn();
		const wrapper = mount(Checkout, {
			props: { ...base, ...filled, defaultNetwork: "mpesa", onContinue },
			attachTo: document.body,
		});
		await wrapper.find("form").trigger("submit");
		await wrapper.setProps({ status: "processing" });
		await wrapper.setProps({ status: "succeeded" });
		expect(wrapper.find(".senly-checkout__pay").attributes("data-phase")).toBe(
			"paid",
		);
		expect(wrapper.find(".senly-checkout__success").exists()).toBe(false);

		vi.advanceTimersByTime(CHECKOUT_RECEIPT_DELAY_MS);
		await nextTick();
		const success = wrapper.find(".senly-checkout__success");
		expect(success.exists()).toBe(true);
		expect(success.find(".senly-checkout__success-title").text()).toBe(
			CHECKOUT_DEFAULTS.paymentSuccessTitle,
		);
		expect(success.findAll("dd")[1]!.text()).toBe("M-Pesa");
		expect(wrapper.find("form").attributes("aria-hidden")).toBe("true");
		await success.find(".senly-checkout__continue").trigger("click");
		expect(onContinue).toHaveBeenCalledOnce();

		await wrapper.setProps({ status: "idle" });
		expect(
			wrapper.find(".senly-checkout__success").attributes("data-hidden"),
		).toBe("");
		vi.advanceTimersByTime(CHECKOUT_RECEIPT_EXIT_MS);
		await nextTick();
		expect(wrapper.find(".senly-checkout__success").exists()).toBe(false);
	});

	it("moves keyboard focus from Pay to the receipt heading", async () => {
		vi.useFakeTimers();
		const wrapper = mount(Checkout, {
			props: { ...base, ...filled },
			attachTo: document.body,
		});
		wrapper.find<HTMLButtonElement>(".senly-checkout__pay").element.focus();
		await wrapper.setProps({ status: "succeeded" });
		vi.advanceTimersByTime(CHECKOUT_RECEIPT_DELAY_MS);
		await nextTick();
		await nextTick();
		expect(document.activeElement).toBe(
			wrapper.find(".senly-checkout__success-title").element,
		);
	});

	it("titles a subscription and shows the default mandate", () => {
		const wrapper = render({ mode: "subscription" });
		expect(wrapper.find(".senly-checkout__title").text()).toBe(
			"Subscribe to Pro plan",
		);
		expect(wrapper.find(".senly-checkout__pay-label").text()).toBe(
			CHECKOUT_DEFAULTS.subscribeLabel,
		);
		expect(wrapper.find(".senly-checkout__terms").text()).toContain("Acme");
	});

	it("moves focus from Pay to the first invalid field on an invalid submit", async () => {
		const wrapper = render();
		wrapper.find<HTMLButtonElement>(".senly-checkout__pay").element.focus();
		await wrapper.find("form").trigger("submit");
		await nextTick();
		expect(document.activeElement).toBe(
			wrapper.find('input[type="email"]').element,
		);
	});

	it("hides the previous attempt's failure once a new submit shows field errors", async () => {
		const wrapper = render({
			status: "failed",
			error: "Payment cancelled.",
			onRetry: vi.fn(),
		});
		expect(wrapper.find('form [role="alert"]').text()).toBe(
			"Payment cancelled.",
		);
		await wrapper.find("form").trigger("submit");
		expect(wrapper.find(".senly-checkout__field-error").exists()).toBe(true);
		expect(wrapper.find('form [role="alert"]').text()).toBe("");
		expect(
			wrapper
				.find(".senly-checkout__failed")
				.element.closest(".senly-checkout__collapse")
				?.hasAttribute("data-open"),
		).toBe(false);
	});

	it("clears field errors when the buyer chooses Try again", async () => {
		const onRetry = vi.fn();
		const wrapper = render({ onRetry });
		await wrapper.find("form").trigger("submit");
		expect(wrapper.find(".senly-checkout__field-error").exists()).toBe(true);
		await wrapper.setProps({ status: "failed", error: "Payment cancelled." });
		await wrapper.find(".senly-checkout__retry").trigger("click");
		expect(onRetry).toHaveBeenCalledOnce();
		expect(wrapper.find(".senly-checkout__field-error").exists()).toBe(false);
		expect(wrapper.find('[aria-invalid="true"]').exists()).toBe(false);
	});

	it("leaves out the network field when the method has one network", () => {
		const wrapper = render({
			paymentMethods: [
				{
					id: "phone",
					kind: "mobile-money",
					label: "Mobile money",
					networks: [{ id: "mpesa", label: "M-Pesa" }],
				},
			],
		});
		expect(wrapper.find('[role="combobox"]').exists()).toBe(false);
	});

	it("names each network once when the method has several", () => {
		const wrapper = render({
			paymentMethods: [
				{
					id: "phone",
					kind: "mobile-money",
					label: "Mobile money",
					networks: [
						{ id: "mpesa", label: "M-Pesa", logo: h("svg") },
						{ id: "t-kash", label: "T-Kash" },
					],
				},
			],
		});
		const trigger = wrapper.find('[role="combobox"]');
		expect(trigger.text()).toBe("M-Pesa");
		expect(trigger.find(".senly-checkout__select-value svg").exists()).toBe(
			false,
		);
	});
});
