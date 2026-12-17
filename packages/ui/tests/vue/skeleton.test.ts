import { Skeleton as ReactSkeleton } from "@senly/ui/react/skeleton";
import { createElement } from "react";
import { describe, it } from "vitest";
import { h } from "vue";

import { Skeleton } from "../../src/vue/skeleton";
import { expectSameMarkup } from "./layout-harness";

describe("Skeleton", () => {
	it("renders the same markup as React", async () => {
		await expectSameMarkup(
			createElement(ReactSkeleton, { className: "consumer" }),
			() => h(Skeleton, { class: "consumer" }),
		);
	});
});
