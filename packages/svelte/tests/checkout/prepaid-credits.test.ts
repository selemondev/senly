import {
	DEFAULT_NETWORKS,
	defaultPrepaidCreditsLabels,
	PREPAID_RECEIPT_DELAY_MS,
} from "@senly/billing-core";
import {
	PrepaidCredits as ReactPrepaidCredits,
	type PrepaidCreditsProps as ReactPrepaidCreditsProps,
} from "@senly/react";
import { fireEvent, render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { tick } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

import PrepaidCredits from "../../src/components/checkout/PrepaidCredits.svelte";
import type { PrepaidCreditsProps } from "../../src/components/checkout/types.js";
import { expectNoAxeViolations } from "../a11y";
import { renderReact, renderSvelte, serialise } from "./parity.js";

const base = {
	balance: 1800,
	format: { style: "currency", currency: "KES", maximumFractionDigits: 0 },
	locales: "en-KE",
} satisfies PrepaidCreditsProps;

const networks = [...DEFAULT_NETWORKS, { id: "t-kash", label: "T-Kash" }];

async function expectParity(
	props: PrepaidCreditsProps & Omit<ReactPrepaidCreditsProps, "className">,
) {
	const { class: svelteClass, ...shared } = props;
	const react = await renderReact(
		createElement(ReactPrepaidCredits, { ...shared, className: svelteClass }),
	);
	const reactTree = serialise(react);
	await expectNoAxeViolations(react);
	react.remove();
	const svelte = await renderSvelte(PrepaidCredits, props);
	expect(serialise(svelte)).toBe(reactTree);
	await expectNoAxeViolations(svelte);
}

describe("PrepaidCredits parity with @senly/react", () => {
	it("matches the default card with a meter, days left and history", async () => {
		await expectParity({
			...base,
			class: "consumer",
			baseline: 2600,
			dailyUsage: 90,
			history: [
				{
					id: "1",
					date: "12 Oct",
					amount: 1000,
					network: "mpesa",
					status: "succeeded",
				},
				{
					id: "2",
					date: "10 Oct",
					amount: 500,
					network: "Bank",
					status: "pending",
				},
				{
					id: "3",
					date: "8 Oct",
					amount: 2500,
					network: "t-kash",
					status: "failed",
				},
			],
		});
	});

	it("matches the low and empty balance tones", async () => {
		await expectParity({ ...base, balance: 300, baseline: 2600 });
		await expectParity({ ...base, balance: 0, baseline: 2600, dailyUsage: 50 });
	});

	it("matches a custom starting amount, custom networks, no presets and an empty history", async () => {
		await expectParity({
			...base,
			presets: [],
			defaultAmount: 750,
			networks: [
				{ id: "a", label: "Alpha", logo: "A" },
				{ id: "b", label: "Beta" },
			],
			network: "b",
			phoneNumber: "0712345678",
			history: [],
			labels: { title: "Wallet", hint: "Custom hint" },
		});
	});

	it("matches the processing, failed and succeeded states", async () => {
		await expectParity({
			...base,
			defaultAmount: 1000,
			status: "processing",
			phoneNumber: "0712345678",
		});
		await expectParity({
			...base,
			status: "failed",
			error: "Declined",
			onRetry: () => {},
		});
		await expectParity({ ...base, status: "failed" });
		await expectParity({ ...base, status: "succeeded", reference: "TX-9" });
	});

	it("matches a format without a currency", async () => {
		await expectParity({ balance: 42, presets: [10, 20] });
	});
});

describe("PrepaidCredits behaviour", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	const submitButton = () =>
		document.querySelector<HTMLButtonElement>(
			".senly-prepaid-credits__submit",
		)!;

	it("selects a preset and shows its amount on the submit button", async () => {
		const onAmountChange = vi.fn();
		render(PrepaidCredits, { ...base, onAmountChange });
		await fireEvent.click(screen.getByLabelText(/2,500/));
		expect(onAmountChange).toHaveBeenCalledWith(2500);
		expect(
			submitButton().querySelector("[data-label=idle] number-flow-svelte"),
		).not.toBeNull();
	});

	it("switches to the custom amount and reports the parsed value", async () => {
		const onAmountChange = vi.fn();
		render(PrepaidCredits, { ...base, defaultAmount: 500, onAmountChange });
		const custom = screen.getByLabelText("Other amount");
		await fireEvent.input(custom, { target: { value: "1250" } });
		expect(onAmountChange).toHaveBeenLastCalledWith(1250);
		expect(custom.parentElement?.hasAttribute("data-active")).toBe(true);
		const preset = screen.getByLabelText<HTMLInputElement>(/^Ksh\s500$/);
		expect(preset.checked).toBe(false);
	});

	it("validates the amount and phone and focuses the first invalid field", async () => {
		const onTopUp = vi.fn();
		render(PrepaidCredits, { ...base, presets: [], onTopUp });
		await fireEvent.click(submitButton());

		const custom = screen.getByLabelText("Other amount");
		expect(onTopUp).not.toHaveBeenCalled();
		expect(custom.getAttribute("aria-invalid")).toBe("true");
		expect(document.activeElement).toBe(custom);
		expect(
			document.getElementById(custom.getAttribute("aria-describedby")!)
				?.textContent,
		).toBeTruthy();

		await fireEvent.input(custom, { target: { value: "300" } });
		expect(custom.hasAttribute("aria-invalid")).toBe(false);
		await fireEvent.click(submitButton());
		const phone = screen.getByLabelText("Phone number");
		expect(phone.getAttribute("aria-invalid")).toBe("true");
		expect(document.activeElement).toBe(phone);

		await fireEvent.input(phone, { target: { value: "0712" } });
		expect(phone.hasAttribute("aria-invalid")).toBe(false);
	});

	it("tops up on M-Pesa with the number as +254 followed by 9 digits", async () => {
		const onTopUp = vi.fn();
		const onPhoneNumberChange = vi.fn();
		render(PrepaidCredits, {
			...base,
			defaultAmount: 1000,
			defaultNetwork: "mpesa",
			onTopUp,
			onPhoneNumberChange,
		});
		await fireEvent.input(screen.getByLabelText("Phone number"), {
			target: { value: " 0712 345 678 " },
		});
		expect(onPhoneNumberChange).toHaveBeenLastCalledWith(" 0712 345 678 ");
		await fireEvent.click(submitButton());
		expect(onTopUp).toHaveBeenCalledWith({
			amount: 1000,
			network: "mpesa",
			phoneNumber: "+254712345678",
		});
	});

	it("rejects a non-Kenyan M-Pesa number with the Kenyan-number message", async () => {
		const onTopUp = vi.fn();
		render(PrepaidCredits, {
			...base,
			defaultAmount: 1000,
			defaultNetwork: "mpesa",
			phoneNumber: "+15551234567",
			onTopUp,
		});
		await fireEvent.click(submitButton());
		const phone = screen.getByLabelText("Phone number");
		expect(phone.getAttribute("aria-invalid")).toBe("true");
		expect(
			document.getElementById(phone.getAttribute("aria-describedby")!)
				?.textContent,
		).toBe(defaultPrepaidCreditsLabels.phoneKenyan);
		expect(onTopUp).not.toHaveBeenCalled();
	});

	it("tops up on T-Kash with the trimmed number as typed", async () => {
		const onTopUp = vi.fn();
		render(PrepaidCredits, {
			...base,
			networks,
			defaultAmount: 1000,
			defaultNetwork: "t-kash",
			phoneNumber: " 0712 345 678 ",
			onTopUp,
		});
		await fireEvent.click(submitButton());
		expect(onTopUp).toHaveBeenCalledWith({
			amount: 1000,
			network: "t-kash",
			phoneNumber: "0712 345 678",
		});
	});

	it("retries the last request when no onRetry is given", async () => {
		const onTopUp = vi.fn();
		const { rerender } = render(PrepaidCredits, {
			...base,
			defaultAmount: 500,
			phoneNumber: "0712345678",
			onTopUp,
		});
		expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
		await fireEvent.click(submitButton());
		await rerender({ status: "failed" });
		await fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		expect(onTopUp).toHaveBeenCalledTimes(2);
		expect(onTopUp.mock.calls[1]).toEqual(onTopUp.mock.calls[0]);
	});

	it("changes the network through the select and tops up on it", async () => {
		const onNetworkChange = vi.fn();
		const onTopUp = vi.fn();
		render(PrepaidCredits, {
			...base,
			networks,
			phoneNumber: "0712345678",
			onNetworkChange,
			onTopUp,
		});
		const trigger = screen.getByRole("combobox", { name: "Network" });
		await userEvent.click(trigger);
		await userEvent.click(
			await screen.findByRole("option", { name: "T-Kash" }),
		);
		expect(onNetworkChange).toHaveBeenCalledWith("t-kash");
		expect(trigger.textContent).toBe("T-Kash");

		await fireEvent.click(submitButton());
		expect(onTopUp).toHaveBeenCalledWith(
			expect.objectContaining({ network: "t-kash" }),
		);
	});

	it("leaves out the network select for one network and tops up on it", async () => {
		const onTopUp = vi.fn();
		render(PrepaidCredits, {
			...base,
			networks: [{ id: "mpesa", label: "M-PESA" }],
			phoneNumber: "0712345678",
			onTopUp,
		});
		expect(screen.queryByRole("combobox", { name: "Network" })).toBeNull();

		await fireEvent.click(submitButton());
		expect(onTopUp).toHaveBeenCalledWith(
			expect.objectContaining({ network: "mpesa" }),
		);
	});

	it("calls onRetry instead of resending when given", async () => {
		const onRetry = vi.fn();
		const onTopUp = vi.fn();
		render(PrepaidCredits, { ...base, status: "failed", onRetry, onTopUp });
		await fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		expect(onRetry).toHaveBeenCalledTimes(1);
		expect(onTopUp).not.toHaveBeenCalled();
	});

	it("ignores submits while locked", async () => {
		const onTopUp = vi.fn();
		render(PrepaidCredits, {
			...base,
			defaultAmount: 500,
			phoneNumber: "0712345678",
			status: "processing",
			onTopUp,
		});
		expect(submitButton().getAttribute("aria-disabled")).toBe("true");
		await fireEvent.submit(submitButton().closest("form")!);
		expect(onTopUp).not.toHaveBeenCalled();
	});

	it("shows the receipt with what was submitted after the success delay", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const onDone = vi.fn();
		const { rerender } = render(PrepaidCredits, {
			...base,
			networks,
			defaultAmount: 1000,
			defaultNetwork: "t-kash",
			phoneNumber: "0712345678",
			onDone,
		});
		await fireEvent.click(submitButton());
		await rerender({ status: "succeeded", balance: 2800 });
		expect(
			document.querySelector(".senly-prepaid-credits__success"),
		).toBeNull();
		vi.advanceTimersByTime(PREPAID_RECEIPT_DELAY_MS);
		await tick();

		const form = document.querySelector("form")!;
		expect(form.hasAttribute("inert")).toBe(true);
		const details = [
			...document.querySelectorAll(".senly-prepaid-credits__detail"),
		].map((detail) => detail.querySelector("dt")?.textContent);
		expect(details).toEqual(["Amount added", "New balance", "Paid with"]);
		expect(
			document.querySelector(".senly-prepaid-credits__details")?.textContent,
		).toContain("T-Kash");
		await fireEvent.click(screen.getByRole("button", { name: "Done" }));
		expect(onDone).toHaveBeenCalledTimes(1);

		await rerender({ status: "idle" });
		expect(
			document.querySelector(".senly-prepaid-credits__success"),
		).toBeNull();
		expect(form.hasAttribute("inert")).toBe(false);
	});

	it("returns focus to the submit button when the receipt holding it closes", async () => {
		const { rerender } = render(PrepaidCredits, {
			...base,
			defaultAmount: 1000,
			phoneNumber: "0712345678",
			status: "succeeded",
			onDone: () => {},
		});
		await tick();
		screen.getByRole("button", { name: "Done" }).focus();
		await rerender({ status: "idle" });
		await tick();
		expect(document.activeElement).toBe(submitButton());
	});
});

describe("PrepaidCredits controlled and uncontrolled pairs", () => {
	it("starts the phone from defaultPhoneNumber and follows the host's phoneNumber", async () => {
		const onPhoneNumberChange = vi.fn();
		const { rerender } = render(PrepaidCredits, {
			...base,
			defaultPhoneNumber: "0700",
			onPhoneNumberChange,
		});
		const phone = screen.getByLabelText<HTMLInputElement>("Phone number");
		expect(phone.value).toBe("0700");
		await fireEvent.input(phone, { target: { value: "0711" } });
		expect(onPhoneNumberChange).toHaveBeenCalledWith("0711");
		await rerender({ phoneNumber: "0722" });
		expect(phone.value).toBe("0722");
	});

	it("starts the network from defaultNetwork and follows the host's network", async () => {
		const { rerender } = render(PrepaidCredits, {
			...base,
			networks,
			defaultNetwork: "mpesa",
		});
		const trigger = screen.getByRole("combobox", { name: "Network" });
		expect(trigger.textContent).toBe("M-Pesa");
		await rerender({ network: "t-kash" });
		expect(trigger.textContent).toBe("T-Kash");
	});

	it("formats a 150000 pack as KES 1,500.00 when currency='KES' and submits network slug and phone", async () => {
		const onTopUp = vi.fn();
		const { container } = render(PrepaidCredits, {
			balance: 200_000,
			currency: "KES",
			presets: [50_000, 150_000],
			defaultAmount: 150_000,
			defaultNetwork: "mpesa",
			defaultPhoneNumber: "0712345678",
			onTopUp,
		});
		const presetLabels = [
			...container.querySelectorAll(".senly-prepaid-credits__preset-text"),
		].map((node) => node.textContent);
		expect(presetLabels).toContain("KES 1,500.00");
		await fireEvent.click(
			container.querySelector<HTMLButtonElement>(
				".senly-prepaid-credits__submit",
			)!,
		);
		expect(onTopUp).toHaveBeenCalledWith({
			amount: 150_000,
			network: "mpesa",
			phoneNumber: "+254712345678",
		});
	});
});
