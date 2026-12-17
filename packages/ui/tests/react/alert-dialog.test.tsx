import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
	AlertDialog,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "../../src/alert-dialog";

describe("AlertDialog", () => {
	it("renders its trigger and composes without throwing", () => {
		const markup = renderToStaticMarkup(
			<AlertDialog>
				<AlertDialogTrigger className="consumer-class">
					Delete
				</AlertDialogTrigger>
				<AlertDialogContent>
					<AlertDialogTitle>Are you sure?</AlertDialogTitle>
					<AlertDialogDescription>
						This cannot be undone.
					</AlertDialogDescription>
				</AlertDialogContent>
			</AlertDialog>,
		);

		expect(markup).toContain('data-slot="alert-dialog-trigger"');
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("Delete");
	});
});
