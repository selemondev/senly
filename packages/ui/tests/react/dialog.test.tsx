import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
	DialogTrigger,
} from "../../src/dialog";

describe("Dialog", () => {
	it("renders its trigger and composes without throwing", () => {
		const markup = renderToStaticMarkup(
			<Dialog>
				<DialogTrigger className="consumer-class">Open</DialogTrigger>
				<DialogContent>
					<DialogTitle>Confirm</DialogTitle>
					<DialogDescription>Are you sure?</DialogDescription>
				</DialogContent>
			</Dialog>,
		);

		expect(markup).toContain('data-slot="dialog-trigger"');
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("Open");
	});
});
