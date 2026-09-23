import type { MouseEvent, ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import type { InputGroupAddonProps } from "../src/input-group";
import { InputGroupAddon } from "../src/input-group";

type AddonClick = (event: MouseEvent<HTMLDivElement>) => void;
type AddonRender = {
	render: (
		props: InputGroupAddonProps,
		ref: null,
	) => ReactElement<{ onClick: AddonClick }>;
};

// SAFETY: a forwardRef component carries its render function; this suite has
// no DOM to mount into, so it renders the addon's element directly.
const { render } = InputGroupAddon as unknown as AddonRender;

/** Clicks the addon with the smallest node shapes its handler reads. */
const click = (
	onClick: InputGroupAddonProps["onClick"],
	{ onButton = false } = {},
) => {
	const control = { focus: vi.fn() };
	const event = {
		defaultPrevented: false,
		preventDefault() {
			event.defaultPrevented = true;
		},
		target: { closest: () => (onButton ? {} : null) },
		currentTarget: {
			parentElement: {
				querySelector: (selector: string) =>
					selector === ".senly-input-group__control" ? control : null,
			},
		},
	};
	// SAFETY: the handler reads only the fields the fake above provides.
	render({ onClick }, null).props.onClick(
		event as unknown as MouseEvent<HTMLDivElement>,
	);
	return control.focus;
};

describe("InputGroupAddon", () => {
	it("moves a click on the addon into the group's control", () => {
		expect(click(undefined)).toHaveBeenCalledOnce();
	});

	it("leaves focus with a button inside the addon", () => {
		expect(click(undefined, { onButton: true })).not.toHaveBeenCalled();
	});

	it("runs the consumer's handler and lets it opt out", () => {
		const onClick = vi.fn((event: MouseEvent<HTMLDivElement>) =>
			event.preventDefault(),
		);
		const focus = click(onClick);

		expect(onClick).toHaveBeenCalledOnce();
		expect(focus).not.toHaveBeenCalled();
	});
});
