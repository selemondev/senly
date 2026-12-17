// @vitest-environment happy-dom
import {
	DEFAULT_NETWORKS,
	defaultPrepaidCreditsLabels,
} from "@senly/billing-core";
import { Activity, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	PrepaidCredits,
	type PrepaidCreditsProps,
} from "../src/components/prepaid-credits";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | null = null;

function renderPrepaid(props: Partial<PrepaidCreditsProps>) {
	const host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	const render = (next: Partial<PrepaidCreditsProps>) =>
		act(() =>
			root?.render(
				<PrepaidCredits balance={1200} defaultAmount={1000} {...next} />,
			),
		);
	render(props);
	const form = host.querySelector("form");
	if (!form) throw new Error("top-up form not rendered");
	const submit = () =>
		act(() => {
			form.dispatchEvent(
				new Event("submit", { bubbles: true, cancelable: true }),
			);
		});
	return { host, submit, rerender: render };
}

afterEach(() => {
	act(() => root?.unmount());
	root = null;
	document.body.innerHTML = "";
});

describe("PrepaidCredits phone rule", () => {
	it("tops up on M-Pesa with the number as +254 followed by 9 digits", () => {
		const onTopUp = vi.fn();
		const { submit } = renderPrepaid({
			defaultNetwork: "mpesa",
			defaultPhoneNumber: " 0712 345 678 ",
			onTopUp,
		});
		submit();
		expect(onTopUp).toHaveBeenCalledWith({
			amount: 1000,
			network: "mpesa",
			phoneNumber: "+254712345678",
		});
	});

	it("rejects a non-Kenyan M-Pesa number with the Kenyan-number message", () => {
		const onTopUp = vi.fn();
		const { host, submit } = renderPrepaid({
			defaultNetwork: "mpesa",
			defaultPhoneNumber: "+15551234567",
			onTopUp,
		});
		submit();
		const input = host.querySelector<HTMLInputElement>('input[type="tel"]');
		expect(input?.getAttribute("aria-invalid")).toBe("true");
		const describedBy = input?.getAttribute("aria-describedby");
		expect(
			describedBy && document.getElementById(describedBy)?.textContent,
		).toBe(defaultPrepaidCreditsLabels.phoneKenyan);
		expect(onTopUp).not.toHaveBeenCalled();
	});

	it("tops up on T-Kash with the trimmed number as typed", () => {
		const onTopUp = vi.fn();
		const { submit } = renderPrepaid({
			networks: [...DEFAULT_NETWORKS, { id: "t-kash", label: "T-Kash" }],
			defaultNetwork: "t-kash",
			defaultPhoneNumber: " 0712 345 678 ",
			onTopUp,
		});
		submit();
		expect(onTopUp).toHaveBeenCalledWith({
			amount: 1000,
			network: "t-kash",
			phoneNumber: "0712 345 678",
		});
	});

	it("formats a 150000 pack as KES 1,500.00 when currency='KES' and submits network slug and phone", () => {
		const onTopUp = vi.fn();
		const { host, submit } = renderPrepaid({
			currency: "KES",
			balance: 200_000,
			presets: [50_000, 150_000],
			defaultAmount: 150_000,
			defaultNetwork: "mpesa",
			defaultPhoneNumber: "0712345678",
			onTopUp,
		});
		const labels = [
			...host.querySelectorAll(".senly-prepaid-credits__preset-text"),
		].map((node) => node.textContent);
		expect(labels).toContain("KES 1,500.00");
		submit();
		expect(onTopUp).toHaveBeenCalledWith({
			amount: 150_000,
			network: "mpesa",
			phoneNumber: "+254712345678",
		});
	});
});

describe("PrepaidCredits retry", () => {
	const retryButton = (host: HTMLElement) =>
		host.querySelector<HTMLButtonElement>(".senly-prepaid-credits__retry");

	it("resends the last top-up when no onRetry is given", () => {
		const onTopUp = vi.fn();
		const props = {
			defaultNetwork: "mpesa",
			defaultPhoneNumber: "0712345678",
			onTopUp,
		};
		const { host, submit, rerender } = renderPrepaid(props);
		rerender({ ...props, status: "failed" });
		expect(retryButton(host)).toBeNull();
		rerender({ ...props, status: "idle" });
		submit();
		rerender({ ...props, status: "failed" });
		act(() => retryButton(host)?.click());
		expect(onTopUp).toHaveBeenCalledTimes(2);
		expect(onTopUp.mock.calls[1]).toEqual(onTopUp.mock.calls[0]);
	});

	it("calls onRetry instead of resending when given", () => {
		const onTopUp = vi.fn();
		const onRetry = vi.fn();
		const { host } = renderPrepaid({ status: "failed", onRetry, onTopUp });
		act(() => retryButton(host)?.click());
		expect(onRetry).toHaveBeenCalledTimes(1);
		expect(onTopUp).not.toHaveBeenCalled();
	});
});

describe("PrepaidCredits hidden and shown again", () => {
	it("keeps the last top-up for Try again after an Activity hides it", () => {
		const host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
		const onTopUp = vi.fn();
		const render = (
			mode: "visible" | "hidden",
			status: PrepaidCreditsProps["status"],
		) =>
			act(() =>
				root?.render(
					<Activity mode={mode}>
						<PrepaidCredits
							balance={1200}
							defaultAmount={1000}
							defaultNetwork="mpesa"
							defaultPhoneNumber="0712345678"
							status={status}
							onTopUp={onTopUp}
						/>
					</Activity>,
				),
			);
		render("visible", "idle");
		act(() => {
			host
				.querySelector("form")
				?.dispatchEvent(
					new Event("submit", { bubbles: true, cancelable: true }),
				);
		});
		render("visible", "failed");
		render("hidden", "failed");
		render("visible", "failed");
		const retry = host.querySelector<HTMLButtonElement>(
			".senly-prepaid-credits__retry",
		);
		expect(retry).not.toBeNull();
		act(() => retry?.click());
		expect(onTopUp).toHaveBeenCalledTimes(2);
		expect(onTopUp.mock.calls[1]).toEqual(onTopUp.mock.calls[0]);
	});
});
