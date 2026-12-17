import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
	Pagination,
	PaginationContent,
	PaginationItem,
	PaginationLink,
} from "../../src/pagination";

describe("Pagination", () => {
	it("marks the active page and composes design-system slots", () => {
		const markup = renderToStaticMarkup(
			<Pagination className="consumer-class">
				<PaginationContent>
					<PaginationItem>
						<PaginationLink href="#" isActive>
							1
						</PaginationLink>
					</PaginationItem>
					<PaginationItem>
						<PaginationLink href="#">2</PaginationLink>
					</PaginationItem>
				</PaginationContent>
			</Pagination>,
		);

		expect(markup).toContain('aria-label="pagination"');
		expect(markup).toContain('data-slot="pagination-link"');
		expect(markup).toContain('aria-current="page"');
		expect(markup).toContain("senly-pagination__link--active");
		expect(markup).toContain("consumer-class");
	});
});
