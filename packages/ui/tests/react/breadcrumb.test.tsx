import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
} from "../../src/breadcrumb";

describe("Breadcrumb", () => {
	it("composes an accessible breadcrumb trail", () => {
		const markup = renderToStaticMarkup(
			<Breadcrumb className="consumer-class">
				<BreadcrumbList>
					<BreadcrumbItem>
						<BreadcrumbLink href="/">Home</BreadcrumbLink>
					</BreadcrumbItem>
					<BreadcrumbSeparator />
					<BreadcrumbItem>
						<BreadcrumbPage>Settings</BreadcrumbPage>
					</BreadcrumbItem>
				</BreadcrumbList>
			</Breadcrumb>,
		);

		expect(markup).toContain('aria-label="breadcrumb"');
		expect(markup).toContain('data-slot="breadcrumb-list"');
		expect(markup).toContain('data-slot="breadcrumb-link"');
		expect(markup).toContain('aria-current="page"');
		expect(markup).toContain("consumer-class");
		expect(markup).toContain("Home");
	});
});
