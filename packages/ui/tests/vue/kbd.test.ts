import { Kbd as ReactKbd } from "@senly/ui/react/kbd";
import { createElement } from "react";
import { describe, it } from "vitest";
import { h } from "vue";

import { Kbd } from "../../src/vue/kbd";
import { expectSameMarkup } from "./layout-harness";

describe("Kbd", () => {
	it("renders the same markup as React", async () => {
		await expectSameMarkup(
			createElement(ReactKbd, { className: "consumer" }, "⌘K"),
			() => h(Kbd, { class: "consumer" }, () => "⌘K"),
		);
	});
});
