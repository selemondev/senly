import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "../../src/table";

describe("Table", () => {
	it("composes a table with design-system slots", () => {
		const markup = renderToStaticMarkup(
			<Table className="consumer-class">
				<TableHeader>
					<TableRow>
						<TableHead>Name</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					<TableRow>
						<TableCell>Ada</TableCell>
					</TableRow>
				</TableBody>
			</Table>,
		);

		expect(markup).toContain('data-slot="table"');
		expect(markup).toContain('data-slot="table-header"');
		expect(markup).toContain('data-slot="table-cell"');
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("Ada");
	});
});
