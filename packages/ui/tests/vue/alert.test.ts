import {
	Alert as ReactAlert,
	AlertDescription as ReactAlertDescription,
	AlertTitle as ReactAlertTitle,
	alertVariants as reactAlertVariants,
} from "@senly/ui/react/alert";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { h } from "vue";

import {
	Alert,
	AlertDescription,
	AlertTitle,
	alertVariants,
} from "../../src/vue/alert";
import { expectParity } from "./layout-harness";

describe("Alert", () => {
	it.each([undefined, "destructive", "warning"] as const)(
		"matches the React DOM contract for variant %s",
		async (variant) => {
			await expectParity(
				createElement(
					ReactAlert,
					{ variant, className: "consumer" },
					createElement(ReactAlertTitle, null, "Title"),
					createElement(ReactAlertDescription, null, "Description"),
				),
				() =>
					h(Alert, { variant, class: "consumer" }, () => [
						h(AlertTitle, null, () => "Title"),
						h(AlertDescription, null, () => "Description"),
					]),
			);
		},
	);

	it("builds the same classes as the React variant helper", () => {
		expect(alertVariants({ variant: "warning", class: "x" })).toBe(
			reactAlertVariants({ variant: "warning", className: "x" }),
		);
	});
});
