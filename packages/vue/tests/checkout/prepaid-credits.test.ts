import {
	DEFAULT_NETWORKS,
	defaultPrepaidCreditsLabels as labels,
	fill,
	PREPAID_RECEIPT_DELAY_MS,
	prepaidApproveText,
} from "@senly/billing-core";
import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";

import { PrepaidCredits } from "../../src/components/checkout";

const format = { style: "currency", currency: "KES" } as const;

function render(
	props: Partial<InstanceType<typeof PrepaidCredits>["$props"]> = {},
) {
	return mount(PrepaidCredits, {
		props: { balance: 1200, format, locales: "en-KE", ...props },
		attachTo: document.body,
	});
}

afterEach(() => {
	vi.useRealTimers();
	document.body.innerHTML = "";
});

describe("PrepaidCredits", () => {
	it("emits amount-change for presets and parsed custom amounts", async () => {
		const wrapper = render({ presets: [500, 1000] });
		const presets = wrapper.findAll<HTMLInputElement>(
			".senly-prepaid-credits__preset-radio",
		);
		await presets[0]!.setValue(true);
		const custom = wrapper.find<HTMLInputElement>(
			".senly-prepaid-credits__input",
		);
		await custom.setValue("250.5");
		await custom.setValue("abc");
		expect(wrapper.emitted("amount-change")).toEqual([[500], [250.5], [null]]);
		expect(presets[0]!.element.checked).toBe(false);
		expect(
			wrapper
				.find(".senly-prepaid-credits__input-wrap")
				.attributes("data-active"),
		).toBe("");
	});

	it("validates the amount and phone, focusing the first invalid field", async () => {
		const wrapper = render({ presets: [500] });
		await wrapper.find(".senly-prepaid-credits__input").setValue("");
		await wrapper.find("form").trigger("submit");
		const errors = wrapper.findAll(".senly-prepaid-credits__field-error");
		expect(errors.map((error) => error.text())).toEqual([
			labels.amountRequired,
			labels.phoneRequired,
		]);
		const custom = wrapper.find(".senly-prepaid-credits__input");
		expect(document.activeElement).toBe(custom.element);
		expect(custom.attributes("aria-describedby")).toBe(
			errors[0]!.attributes("id"),
		);
		expect(wrapper.emitted("top-up")).toBeUndefined();

		await wrapper.find('input[type="tel"]').setValue("07");
		expect(wrapper.findAll(".senly-prepaid-credits__field-error")).toHaveLength(
			1,
		);
	});

	it("enforces the minimum with a formatted message", async () => {
		const wrapper = render({
			minAmount: 100,
			defaultPhoneNumber: "0712345678",
		});
		await wrapper.find(".senly-prepaid-credits__input").setValue("50");
		await wrapper.find("form").trigger("submit");
		expect(wrapper.find(".senly-prepaid-credits__field-error").text()).toBe(
			fill(labels.amountMin, {
				min: new Intl.NumberFormat("en-KE", format).format(100),
			}),
		);
	});

	it("emits top-up on M-Pesa with the number as +254 followed by 9 digits, and keeps it for the receipt", async () => {
		vi.useFakeTimers();
		const wrapper = render({
			defaultAmount: 1000,
			defaultPhoneNumber: " 0712345678 ",
			defaultNetwork: "mpesa",
			reference: "TOP-9",
		});
		await wrapper.find("form").trigger("submit");
		expect(wrapper.emitted("top-up")).toEqual([
			[{ amount: 1000, network: "mpesa", phoneNumber: "+254712345678" }],
		]);
		await wrapper.setProps({ status: "processing" });
		const kes1000 = new Intl.NumberFormat("en-KE", format).format(1000);
		expect(wrapper.find(".senly-prepaid-credits__approve").text()).toBe(
			prepaidApproveText(labels, kes1000, " 0712345678 "),
		);
		await wrapper.setProps({ status: "succeeded", balance: 2200 });
		expect(wrapper.find(".senly-prepaid-credits__success").exists()).toBe(
			false,
		);
		vi.advanceTimersByTime(PREPAID_RECEIPT_DELAY_MS);
		await nextTick();
		const details = wrapper.findAll(".senly-prepaid-credits__detail dd");
		expect(details.map((detail) => detail.text())).toEqual([
			kes1000,
			"",
			"M-Pesa",
			"TOP-9",
		]);
		expect(wrapper.find("form").attributes("data-hidden")).toBe("");
		await wrapper.find(".senly-prepaid-credits__done").trigger("click");
		expect(wrapper.emitted("done")).toHaveLength(1);
	});

	it("rejects a non-Kenyan M-Pesa number with the Kenyan-number message", async () => {
		const wrapper = render({
			defaultAmount: 1000,
			defaultPhoneNumber: "+15551234567",
			defaultNetwork: "mpesa",
		});
		await wrapper.find("form").trigger("submit");
		const phone = wrapper.get('input[type="tel"]');
		expect(phone.attributes("aria-invalid")).toBe("true");
		expect(
			document.getElementById(phone.attributes("aria-describedby")!)
				?.textContent,
		).toBe(labels.phoneKenyan);
		expect(wrapper.emitted("top-up")).toBeUndefined();
	});

	it("emits top-up on T-Kash with the trimmed number as typed", async () => {
		const wrapper = render({
			networks: [...DEFAULT_NETWORKS, { id: "t-kash", label: "T-Kash" }],
			defaultAmount: 1000,
			defaultPhoneNumber: " 0712 345 678 ",
			defaultNetwork: "t-kash",
		});
		await wrapper.find("form").trigger("submit");
		expect(wrapper.emitted("top-up")).toEqual([
			[{ amount: 1000, network: "t-kash", phoneNumber: "0712 345 678" }],
		]);
	});

	it("retries by resending the last request, or through onRetry when bound", async () => {
		const wrapper = render({
			defaultAmount: 500,
			defaultPhoneNumber: "0712345678",
		});
		await wrapper.setProps({ status: "failed" });
		expect(wrapper.find(".senly-prepaid-credits__retry").exists()).toBe(false);
		expect(wrapper.find(".senly-prepaid-credits__failed").text()).toBe(
			labels.failed,
		);

		await wrapper.setProps({ status: "idle" });
		await wrapper.find("form").trigger("submit");
		await wrapper.setProps({ status: "failed", error: "Declined." });
		await wrapper.find(".senly-prepaid-credits__retry").trigger("click");
		expect(wrapper.emitted("top-up")).toHaveLength(2);
		expect(wrapper.find('[role="alert"]').text()).toBe("Declined.");

		const onRetry = vi.fn();
		const bound = render({ status: "failed", onRetry });
		await bound.find(".senly-prepaid-credits__retry").trigger("click");
		expect(onRetry).toHaveBeenCalledOnce();
		expect(bound.emitted("top-up")).toBeUndefined();
	});

	it("reports the balance against the baseline and warns when low", () => {
		const wrapper = render({ balance: 300, baseline: 2600, dailyUsage: 100 });
		const meter = wrapper.find('[role="meter"]');
		expect(meter.attributes("aria-valuenow")).toBe("300");
		expect(meter.attributes("aria-valuemax")).toBe("2600");
		expect(
			wrapper.find<HTMLElement>(".senly-prepaid-credits__indicator").element
				.style.width,
		).toBe(`${(300 / 2600) * 100}%`);
		expect(wrapper.attributes("data-tone")).toBe("warning");
		expect(wrapper.find(".senly-prepaid-credits__note").text()).toBe(
			labels.lowBalance,
		);
		expect(wrapper.find(".senly-prepaid-credits__days").text()).toBe(
			fill(labels.daysLeftOther, { count: 3 }),
		);
	});

	it("formats a 150000 pack as KES 1,500.00 when currency='KES' and submits network slug and phone", async () => {
		const wrapper = mount(PrepaidCredits, {
			props: {
				balance: 200_000,
				currency: "KES",
				presets: [50_000, 150_000],
				defaultAmount: 150_000,
				defaultNetwork: "mpesa",
				defaultPhoneNumber: "0712345678",
			},
			attachTo: document.body,
		});
		const presetLabels = wrapper
			.findAll(".senly-prepaid-credits__preset-text")
			.map((node) => node.text());
		expect(presetLabels).toContain("KES 1,500.00");
		await wrapper.find("form").trigger("submit");
		expect(wrapper.emitted("top-up")).toEqual([
			[{ amount: 150_000, network: "mpesa", phoneNumber: "+254712345678" }],
		]);
	});
});
