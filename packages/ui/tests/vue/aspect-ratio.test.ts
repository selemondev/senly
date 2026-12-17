import { AspectRatio as ReactAspectRatio } from "@senly/ui/react/aspect-ratio";
import { createElement } from "react";
import { describe, it } from "vitest";
import { h } from "vue";

import { AspectRatio } from "../../src/vue/aspect-ratio";
import { expectSameMarkup } from "./layout-harness";

describe("AspectRatio", () => {
	it.each([undefined, 16 / 9])(
		"renders the same markup as React with ratio %s",
		async (ratio) => {
			await expectSameMarkup(
				createElement(ReactAspectRatio, { ratio, className: "consumer" }),
				() => h(AspectRatio, { ratio, class: "consumer" }),
			);
		},
	);
});
