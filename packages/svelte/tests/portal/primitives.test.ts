import NumberFlowLite from "@senly/billing-core/number-flow";
import {
	AnimatedNumber as ReactAnimatedNumber,
	HoldToConfirm as ReactHoldToConfirm,
	ScrollFadeList as ReactScrollFadeList,
} from "@senly/react";
import { fireEvent, render, screen } from "@testing-library/svelte";
import { createElement } from "react";
import { createRawSnippet, flushSync, tick } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import AnimatedNumber from "../../src/components/portal/AnimatedNumber.svelte";
import HoldToConfirm from "../../src/components/portal/HoldToConfirm.svelte";
import ScrollFadeList from "../../src/components/portal/ScrollFadeList.svelte";
import { reactTree, renderSvelte, tree } from "./fixtures";

function requireFirstHtmlChild(host: HTMLElement): HTMLElement {
	const child = host.firstElementChild;
	if (!(child instanceof HTMLElement)) {
		throw new Error("expected first child to be an HTMLElement");
	}
	return child;
}

describe("AnimatedNumber", () => {
	it("matches React's markup", async () => {
		const props = {
			value: 1234.5,
			locales: "en-US",
			format: { style: "currency", currency: "USD" },
		} as const;
		const react = await reactTree(
			createElement(ReactAnimatedNumber, { ...props, className: "big" }),
		);
		const svelte = tree(
			await renderSvelte(AnimatedNumber, { ...props, class: "big" }),
		);

		expect(svelte).toEqual(react);
		expect(svelte).toEqual([
			{
				tag: "number-flow",
				attributes: { class: "big tabular-nums" },
				children: [],
			},
		]);
	});

	it("hands the formatted value to the custom element", async () => {
		const host = await renderSvelte(AnimatedNumber, {
			value: 42,
			prefix: "~",
			suffix: " calls",
		});
		const element = host.querySelector("number-flow-svelte");
		if (!(element instanceof NumberFlowLite)) {
			throw new Error("expected number-flow-svelte custom element");
		}

		expect(element.created).toBe(true);
		expect(element.hasAttribute("data")).toBe(false);
		expect(
			element.getAttribute("aria-label") ?? element.shadowRoot?.textContent,
		).toContain("calls");
	});

	it("measures before the DOM updates and animates after, once per change, like React", async () => {
		const calls: string[] = [];
		const willUpdate = vi
			.spyOn(NumberFlowLite.prototype, "willUpdate")
			.mockImplementation(() => calls.push("will"));
		const didUpdate = vi
			.spyOn(NumberFlowLite.prototype, "didUpdate")
			.mockImplementation(() => calls.push("did"));
		const setData = vi.spyOn(NumberFlowLite.prototype, "data", "set");
		const { rerender } = render(AnimatedNumber, { value: 10 });
		setData.mockImplementation(() => calls.push("data"));
		expect(calls).toEqual([]);

		await rerender({ value: 100 });
		expect(calls).toEqual(["will", "data", "did"]);
		willUpdate.mockRestore();
		didUpdate.mockRestore();
		setData.mockRestore();
	});
});

describe("ScrollFadeList", () => {
	it("matches React's markup and applies the max height", async () => {
		const react = await reactTree(
			createElement(
				ReactScrollFadeList,
				{ className: "list", maxHeight: "10rem", id: "x" },
				createElement("span", null, "Rows"),
			),
		);
		const host = await renderSvelte(ScrollFadeList, {
			class: "list",
			maxHeight: "10rem",
			id: "x",
			children: createRawSnippet(() => ({ render: () => "<span>Rows</span>" })),
		});

		expect(tree(host)).toEqual(react);
		expect(requireFirstHtmlChild(host).style.maxHeight).toBe("10rem");
	});
});

describe("HoldToConfirm", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	const labels = {
		label: "Cancel plan",
		holdLabel: "Hold to cancel",
		hint: "Press and hold",
		undoLabel: "Undo",
		pendingAnnouncement: "Cancelling",
	};

	it("matches React's idle markup", async () => {
		const onConfirm = () => {};
		const react = await reactTree(
			createElement(ReactHoldToConfirm, {
				...labels,
				onConfirm,
				tone: "destructive",
				className: "danger",
			}),
		);
		const svelte = tree(
			await renderSvelte(HoldToConfirm, {
				...labels,
				onConfirm,
				tone: "destructive",
				class: "danger",
			}),
		);

		expect(svelte).toEqual(react);
	});

	it("sets the timing custom properties", async () => {
		const host = await renderSvelte(HoldToConfirm, {
			...labels,
			onConfirm: () => {},
			durationMs: 800,
			undoMs: 2000,
		});
		const root = requireFirstHtmlChild(host);

		expect(root.style.getPropertyValue("--senly-hold-ms")).toBe("800ms");
		expect(root.style.getPropertyValue("--senly-hold-undo-ms")).toBe("2000ms");
	});

	it("confirms after the hold and the undo window", async () => {
		const onConfirm = vi.fn();
		render(HoldToConfirm, {
			...labels,
			onConfirm,
			durationMs: 1000,
			undoMs: 3000,
		});
		const button = screen.getByRole("button", { name: "Cancel plan" });

		await fireEvent.pointerDown(button, { button: 0, pointerId: 1 });
		expect(button.closest(".senly-hold")?.getAttribute("data-state")).toBe(
			"holding",
		);
		expect(button.querySelector(".senly-hold__label")?.textContent).toBe(
			"Hold to cancel",
		);

		vi.advanceTimersByTime(1000);
		flushSync();
		await tick();
		const undo = screen.getByRole("button", { name: "Undo" });
		expect(undo.closest(".senly-hold")?.getAttribute("data-state")).toBe(
			"pending",
		);
		expect(document.querySelector("[aria-live='polite']")?.textContent).toBe(
			"Cancelling",
		);
		expect(onConfirm).not.toHaveBeenCalled();

		vi.advanceTimersByTime(3000);
		flushSync();
		expect(onConfirm).toHaveBeenCalledOnce();
		expect(screen.getByRole("button", { name: "Cancel plan" })).toBeTruthy();
	});

	it("cancels when released early", async () => {
		const onConfirm = vi.fn();
		render(HoldToConfirm, { ...labels, onConfirm, durationMs: 1000 });
		const button = screen.getByRole("button", { name: "Cancel plan" });

		await fireEvent.pointerDown(button, { button: 0, pointerId: 1 });
		vi.advanceTimersByTime(500);
		await fireEvent.pointerUp(button);
		vi.advanceTimersByTime(5000);

		expect(button.closest(".senly-hold")?.getAttribute("data-state")).toBe(
			"idle",
		);
		expect(onConfirm).not.toHaveBeenCalled();
	});

	it("ignores secondary buttons and disabled holds", async () => {
		const onConfirm = vi.fn();
		const { rerender } = render(HoldToConfirm, {
			...labels,
			onConfirm,
			durationMs: 100,
			undoMs: 0,
		});
		const button = screen.getByRole("button", { name: "Cancel plan" });

		await fireEvent.pointerDown(button, { button: 2, pointerId: 1 });
		vi.advanceTimersByTime(200);
		expect(onConfirm).not.toHaveBeenCalled();

		await rerender({ disabled: true });
		await fireEvent.keyDown(button, { key: "Enter" });
		vi.advanceTimersByTime(200);
		expect(onConfirm).not.toHaveBeenCalled();
	});

	it("holds with the keyboard, moves focus to Undo and back, and undoes", async () => {
		const onConfirm = vi.fn();
		const onUndo = vi.fn();
		render(HoldToConfirm, {
			...labels,
			onConfirm,
			onUndo,
			durationMs: 1000,
			undoMs: 3000,
		});
		const button = screen.getByRole("button", { name: "Cancel plan" });
		button.focus();

		await fireEvent.keyDown(button, { key: " " });
		vi.advanceTimersByTime(1000);
		flushSync();
		await tick();
		const undo = screen.getByRole("button", { name: "Undo" });
		expect(document.activeElement).toBe(undo);

		await fireEvent.click(undo);
		await tick();
		expect(onUndo).toHaveBeenCalledOnce();
		const restored = screen.getByRole("button", { name: "Cancel plan" });
		expect(document.activeElement).toBe(restored);

		vi.advanceTimersByTime(5000);
		expect(onConfirm).not.toHaveBeenCalled();
	});

	it("commits a pending confirmation when unmounted", async () => {
		const onConfirm = vi.fn();
		const { unmount } = render(HoldToConfirm, {
			...labels,
			onConfirm,
			durationMs: 100,
			undoMs: 3000,
		});

		await fireEvent.keyDown(
			screen.getByRole("button", { name: "Cancel plan" }),
			{ key: "Enter" },
		);
		vi.advanceTimersByTime(100);
		unmount();

		expect(onConfirm).toHaveBeenCalledOnce();
	});
});
