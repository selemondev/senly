import * as React from "@senly/ui/react/card";
import { render } from "@testing-library/svelte";
import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";

import CardFixture from "./fixtures/card-fixture.svelte";
import { cleanupReact, renderReact, snapshot } from "./layout-contract.js";

afterEach(cleanupReact);

describe("Card", () => {
	it("matches the React DOM contract", async () => {
		const react = await renderReact(
			h(
				React.Card,
				{ className: "consumer-class" },
				h(
					React.CardHeader,
					null,
					h(React.CardTitle, null, "Invoice"),
					h(React.CardDescription, null, "Due in 7 days"),
					h(React.CardAction, null, "Edit"),
				),
				h(React.CardContent, null, "Body"),
				h(React.CardFooter, null, "Footer"),
			),
		);
		const { container } = render(CardFixture);

		expect(snapshot(container)).toEqual(snapshot(react));
	});
});
