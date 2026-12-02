import * as React from "@senly/ui/react/alert";
import { render } from "@testing-library/svelte";
import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { alertVariants } from "../../src/svelte/components/alert-variants.js";
import AlertFixture from "./fixtures/alert-fixture.svelte";
import { cleanupReact, renderReact, snapshot } from "./layout-contract.js";

afterEach(cleanupReact);

describe("Alert", () => {
	it.each(["default", "destructive", "warning"] as const)(
		"matches the React DOM contract for the %s variant",
		async (variant) => {
			const react = await renderReact(
				h(
					React.Alert,
					{ variant, className: "consumer-class" },
					h(React.AlertTitle, null, "Heads up"),
					h(React.AlertDescription, null, "Your trial ends soon."),
				),
			);
			const { container } = render(AlertFixture, { variant });

			expect(snapshot(container)).toEqual(snapshot(react));
		},
	);

	it("builds the same class list as React's alertVariants", () => {
		expect(alertVariants({ variant: "warning", class: "x" })).toBe(
			React.alertVariants({ variant: "warning", className: "x" }),
		);
	});
});
