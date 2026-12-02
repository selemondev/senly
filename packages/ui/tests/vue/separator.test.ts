import { Separator as ReactSeparator } from "@senly/ui/react/separator";
import { createElement } from "react";
import { describe, it } from "vitest";
import { h } from "vue";

import { Separator } from "../../src/vue/separator";
import { expectParity } from "./layout-harness";

describe("Separator", () => {
	it.each([undefined, "horizontal", "vertical"] as const)(
		"matches the React DOM contract with orientation %s",
		async (orientation) => {
			await expectParity(
				createElement(ReactSeparator, { orientation, className: "consumer" }),
				() => h(Separator, { orientation, class: "consumer" }),
			);
		},
	);
});
