import { Textarea as ReactTextarea } from "@senly/ui/react/textarea";
import { render } from "@testing-library/svelte";
import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";

import Textarea from "../../src/svelte/components/textarea.svelte";
import { renderReact, snapshot, unmountReact } from "./forms-contract.js";

afterEach(unmountReact);

describe("Textarea", () => {
	it("matches the React DOM contract", async () => {
		const props = {
			"aria-label": "Notes",
			"aria-invalid": "true" as const,
			placeholder: "Write",
		};
		const react = await renderReact(
			h(ReactTextarea, { ...props, className: "consumer-class" }),
		);
		const { container } = render(Textarea, {
			...props,
			class: "consumer-class",
		});

		expect(snapshot(container)).toEqual(snapshot(react));
	});
});
