import {
	Breadcrumb as ReactBreadcrumb,
	BreadcrumbEllipsis as ReactBreadcrumbEllipsis,
	BreadcrumbItem as ReactBreadcrumbItem,
	BreadcrumbLink as ReactBreadcrumbLink,
	BreadcrumbList as ReactBreadcrumbList,
	BreadcrumbPage as ReactBreadcrumbPage,
	BreadcrumbSeparator as ReactBreadcrumbSeparator,
} from "@senly/ui/react/breadcrumb";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { h } from "vue";

import {
	Breadcrumb,
	BreadcrumbEllipsis,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
} from "../../src/vue/breadcrumb";
import { expectSameMarkup } from "./layout-harness";

const react = createElement(
	ReactBreadcrumb,
	{ className: "consumer" },
	createElement(
		ReactBreadcrumbList,
		null,
		createElement(
			ReactBreadcrumbItem,
			null,
			createElement(ReactBreadcrumbLink, { href: "/" }, "Home"),
		),
		createElement(ReactBreadcrumbSeparator),
		createElement(
			ReactBreadcrumbItem,
			null,
			createElement(ReactBreadcrumbEllipsis),
		),
		createElement(ReactBreadcrumbSeparator, null, "/"),
		createElement(
			ReactBreadcrumbItem,
			null,
			createElement(ReactBreadcrumbPage, null, "Invoices"),
		),
	),
);

const vue = () =>
	h(Breadcrumb, { class: "consumer" }, () =>
		h(BreadcrumbList, null, () => [
			h(BreadcrumbItem, null, () =>
				h(BreadcrumbLink, { href: "/" }, () => "Home"),
			),
			h(BreadcrumbSeparator),
			h(BreadcrumbItem, null, () => h(BreadcrumbEllipsis)),
			h(BreadcrumbSeparator, null, () => "/"),
			h(BreadcrumbItem, null, () => h(BreadcrumbPage, null, () => "Invoices")),
		]),
	);

describe("Breadcrumb", () => {
	it("renders the same markup as React, including the default chevron and a custom separator", async () => {
		await expectSameMarkup(react, vue);
	});
});
