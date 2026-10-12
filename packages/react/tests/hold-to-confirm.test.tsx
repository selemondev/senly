// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HoldToConfirm } from "../src/components/hold-to-confirm";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

describe("HoldToConfirm", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
		document.body.innerHTML = "";
	});

	it("confirms a mouse hold released after the hold completes instead of undoing it", () => {
		const onConfirm = vi.fn();
		const onUndo = vi.fn();
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		act(() => {
			root.render(
				<HoldToConfirm
					label="Remove"
					onConfirm={onConfirm}
					onUndo={onUndo}
					durationMs={1200}
					undoMs={4000}
				/>,
			);
		});

		const pressed = host.querySelector("button");
		if (!pressed) throw new Error("hold button not rendered");
		act(() => {
			pressed.dispatchEvent(
				new PointerEvent("pointerdown", {
					bubbles: true,
					button: 0,
					isPrimary: true,
				}),
			);
		});
		act(() => {
			vi.advanceTimersByTime(1300);
		});
		act(() => {
			pressed.dispatchEvent(
				new PointerEvent("pointerup", { bubbles: true, button: 0 }),
			);
			pressed.dispatchEvent(
				new MouseEvent("click", { bubbles: true, button: 0 }),
			);
		});
		act(() => {
			vi.advanceTimersByTime(4100);
		});

		expect(onUndo).not.toHaveBeenCalled();
		expect(onConfirm).toHaveBeenCalledTimes(1);
		act(() => root.unmount());
	});
});
