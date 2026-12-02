import { Label as ReactLabel } from "@senly/ui/react/label";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { h } from "vue";

import { Label } from "../../src/vue/label";
import { renderReact, renderVue, snapshot } from "./forms-dom";

describe("Label", () => {
	it("matches the React DOM and keeps its for target", async () => {
		const react = await renderReact(
			createElement(ReactLabel, { htmlFor: "email", className: "x" }, "Email"),
		);
		const vue = await renderVue(() =>
			h(Label, { for: "email", class: "x" }, () => "Email"),
		);
		expect(snapshot(vue)).toEqual(snapshot(react));
		expect(vue.querySelector("label")?.getAttribute("for")).toBe("email");
	});
});
