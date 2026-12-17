import {
	Badge as ReactBadge,
	badgeVariants as reactBadgeVariants,
} from "@senly/ui/react/badge";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { h } from "vue";

import { Badge, badgeVariants } from "../../src/vue/badge";
import { expectParity } from "./layout-harness";

describe("Badge", () => {
	it.each([undefined, "secondary", "outline", "destructive"] as const)(
		"matches the React DOM contract for variant %s",
		async (variant) => {
			await expectParity(
				createElement(ReactBadge, { variant, className: "consumer" }, "New"),
				() => h(Badge, { variant, class: "consumer" }, () => "New"),
			);
		},
	);

	it("builds the same classes as the React variant helper", () => {
		expect(badgeVariants({ variant: "outline", class: "x" })).toBe(
			reactBadgeVariants({ variant: "outline", className: "x" }),
		);
	});
});
