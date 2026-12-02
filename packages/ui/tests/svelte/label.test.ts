import { Label as ReactLabel } from "@senly/ui/react/label";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement as h } from "react";
import { createRawSnippet } from "svelte";
import { afterEach, describe, expect, it } from "vitest";

import Label from "../../src/svelte/components/label.svelte";
import { renderReact, snapshot, unmountReact } from "./forms-contract.js";

afterEach(unmountReact);

const text = (value: string) =>
	createRawSnippet(() => ({ render: () => `<span>${value}</span>` }));

describe("Label", () => {
	it("matches the React DOM contract", async () => {
		const react = await renderReact(
			h(ReactLabel, { htmlFor: "email" }, "Email"),
		);
		const { container } = render(Label, {
			for: "email",
			children: text("Email"),
		});

		expect(snapshot(container)).toEqual(snapshot(react));
	});

	it("focuses its control when clicked", async () => {
		const input = document.createElement("input");
		input.id = "email";
		document.body.append(input);
		render(Label, { for: "email", children: text("Email") });

		await userEvent.click(screen.getByText("Email"));
		expect(document.activeElement).toBe(input);
		input.remove();
	});
});
