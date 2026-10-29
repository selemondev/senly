// @vitest-environment happy-dom
import { defaultPrepaidCreditsLabels } from "@senly/billing-core";
import { act } from "react";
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
	act(() =>
		root?.render(
			<PrepaidCredits balance={1200} defaultAmount={1000} {...props} />,
		),
	);
	const form = host.querySelector("form");
	if (!form) throw new Error("top-up form not rendered");
	const submit = () =>
		act(() => {
			form.dispatchEvent(
				new Event("submit", { bubbles: true, cancelable: true }),
			);
		});
	return { host, submit };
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

	it("tops up on Airtel Money with the trimmed number as typed", () => {
		const onTopUp = vi.fn();
		const { submit } = renderPrepaid({
			defaultNetwork: "airtel-money",
			defaultPhoneNumber: " 0712 345 678 ",
			onTopUp,
		});
		submit();
		expect(onTopUp).toHaveBeenCalledWith({
			amount: 1000,
			network: "airtel-money",
			phoneNumber: "0712 345 678",
		});
	});
});
