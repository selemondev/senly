// @vitest-environment happy-dom
import type { MouseEvent } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { InputGroupAddonProps } from "../../src/input-group";
import { InputGroupAddon } from "../../src/input-group";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	container = document.createElement("div");
	document.body.append(container);
	root = createRoot(container);
});

afterEach(() => {
	act(() => root.unmount());
	container.remove();
});

const click = (
	onClick: InputGroupAddonProps["onClick"],
	{ onButton = false } = {},
) => {
	act(() =>
		root.render(
			<div className="senly-input-group">
				<InputGroupAddon onClick={onClick}>
					{onButton ? <button type="button">Clear</button> : "https://"}
				</InputGroupAddon>
				<input className="senly-input-group__control" />
			</div>,
		),
	);
	const control = container.querySelector("input");
	const target = onButton
		? container.querySelector("button")
		: container.querySelector('[data-slot="input-group-addon"]');
	act(() =>
		target?.dispatchEvent(new window.MouseEvent("click", { bubbles: true })),
	);
	return document.activeElement === control;
};

describe("InputGroupAddon", () => {
	it("moves a click on the addon into the group's control", () => {
		expect(click(undefined)).toBe(true);
	});

	it("leaves focus with a button inside the addon", () => {
		expect(click(undefined, { onButton: true })).toBe(false);
	});

	it("runs the consumer's handler and lets it opt out", () => {
		const onClick = vi.fn((event: MouseEvent<HTMLDivElement>) =>
			event.preventDefault(),
		);

		expect(click(onClick)).toBe(false);
		expect(onClick).toHaveBeenCalledOnce();
	});
});
