import {
	Card as ReactCard,
	CardAction as ReactCardAction,
	CardContent as ReactCardContent,
	CardDescription as ReactCardDescription,
	CardFooter as ReactCardFooter,
	CardHeader as ReactCardHeader,
	CardTitle as ReactCardTitle,
} from "@senly/ui/react/card";
import { createElement } from "react";
import { describe, it } from "vitest";
import { h } from "vue";

import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from "../../src/vue/card";
import { expectParity } from "./layout-harness";

describe("Card", () => {
	it("matches the React DOM contract", async () => {
		await expectParity(
			createElement(
				ReactCard,
				{ className: "consumer" },
				createElement(
					ReactCardHeader,
					null,
					createElement(ReactCardTitle, null, "Plan"),
					createElement(ReactCardDescription, null, "Monthly"),
					createElement(ReactCardAction, null, "Edit"),
				),
				createElement(ReactCardContent, null, "Body"),
				createElement(ReactCardFooter, null, "Footer"),
			),
			() =>
				h(Card, { class: "consumer" }, () => [
					h(CardHeader, null, () => [
						h(CardTitle, null, () => "Plan"),
						h(CardDescription, null, () => "Monthly"),
						h(CardAction, null, () => "Edit"),
					]),
					h(CardContent, null, () => "Body"),
					h(CardFooter, null, () => "Footer"),
				]),
		);
	});
});
