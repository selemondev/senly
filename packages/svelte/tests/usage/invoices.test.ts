import type { InvoiceDocument, InvoiceSummary } from "@senly/billing-core";
import {
	InvoiceDetail as ReactInvoiceDetail,
	InvoiceList as ReactInvoiceList,
} from "@senly/react";
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { createRawSnippet } from "svelte";
import { describe, expect, it, vi } from "vitest";

import InvoiceDetail, {
	type InvoiceDetailProps,
} from "../../src/components/usage/InvoiceDetail.svelte";
import InvoiceList, {
	type InvoiceListProps,
} from "../../src/components/usage/InvoiceList.svelte";
import { expectNoAxeViolations } from "../a11y";
import { domTree, renderReact, renderSvelte } from "./parity";

type ListCase = Omit<InvoiceListProps, "invoices" | "emptyLabel"> & {
	invoices: InvoiceSummary[];
	emptyLabel?: string;
};
type DetailCase = Omit<
	InvoiceDetailProps,
	"invoice" | "merchant" | "payLabel"
> & {
	invoice: InvoiceDocument;
	merchant: { name: string };
	payLabel?: string;
};

const invoices = [
	{
		id: "in_1",
		number: "INV-001",
		date: "Jan 1",
		dueDate: "Jan 15",
		amount: "$20.00",
		status: "paid",
	},
	{
		id: "in_2",
		number: "INV-002",
		date: "Feb 1",
		dueDate: "Feb 15",
		amount: "$40.00",
		status: "open",
	},
	{
		id: "in_3",
		number: "INV-003",
		date: "Mar 1",
		amount: "$60.00",
		status: "overdue",
	},
	{
		id: "in_4",
		number: "INV-004",
		date: "Apr 1",
		amount: "$0.00",
		status: "draft",
	},
	{
		id: "in_5",
		number: "INV-005",
		date: "May 1",
		amount: "$5.00",
		status: "void",
	},
] satisfies InvoiceSummary[];

const document = {
	number: "INV-002",
	status: "open",
	issuedOn: "Feb 1, 2026",
	dueOn: "Feb 15, 2026",
	billedTo: { name: "Acme Inc.", email: "billing@acme.test" },
	lines: [
		{ label: "Pro plan", quantity: 1, amount: "$30.00" },
		{ label: "Extra seats", quantity: 2, amount: "$20.00" },
	],
	subtotal: "$50.00",
	discount: { label: "Launch discount", amount: "-$10.00" },
	total: "$40.00",
	amountDue: "$40.00",
} satisfies InvoiceDocument;

const merchant = { name: "Senly" };

async function listParity(props: ListCase) {
	const { class: className, ...rest } = props;
	const react = await renderReact(
		createElement(ReactInvoiceList, { ...rest, className }),
	);
	await expectNoAxeViolations(react);
	const svelte = await renderSvelte(InvoiceList, props);
	expect(domTree(svelte)).toEqual(domTree(react));
	expect(svelte.textContent).toBe(react.textContent);
	await expectNoAxeViolations(svelte);
}

async function detailParity(props: DetailCase) {
	const { class: className, ...rest } = props;
	const react = await renderReact(
		createElement(ReactInvoiceDetail, { ...rest, className }),
	);
	await expectNoAxeViolations(react);
	const svelte = await renderSvelte(InvoiceDetail, props);
	expect(domTree(svelte)).toEqual(domTree(react));
	expect(svelte.textContent).toBe(react.textContent);
	await expectNoAxeViolations(svelte);
}

describe("InvoiceList parity", () => {
	it("renders every status without actions", async () => {
		await listParity({ invoices });
	});

	it("renders the empty state", async () => {
		await listParity({ invoices: [] });
	});

	it("renders a custom empty label and class", async () => {
		await listParity({
			invoices: [],
			emptyLabel: "Nothing billed",
			class: "extra",
		});
	});

	it("renders interactive rows with a selection", async () => {
		await listParity({ invoices, onSelect: () => {}, selectedId: "in_2" });
	});

	it("applies label and status overrides", async () => {
		await listParity({
			invoices,
			onSelect: () => {},
			labels: {
				caption: "Bills",
				number: "No.",
				dueDate: "By",
				view: "Open {number}",
			},
			statusLabels: { paid: "Settled", overdue: "Late" },
		});
	});
});

describe("InvoiceDetail parity", () => {
	it("renders lines, totals and both actions", async () => {
		await detailParity({
			invoice: document,
			merchant,
			onPay: () => {},
			onDownload: () => {},
		});
	});

	it("renders without actions or optional fields", async () => {
		await detailParity({
			invoice: {
				number: "INV-009",
				status: "paid",
				issuedOn: "Jan 1, 2026",
				billedTo: { name: "Acme Inc." },
				lines: [{ label: "Pro plan", amount: "$30.00" }],
				total: "$30.00",
				amountDue: "$0.00",
			},
			merchant,
		});
	});

	it("hides pay for non-payable statuses", async () => {
		for (const status of ["draft", "paid", "void"] as const) {
			await detailParity({
				invoice: { ...document, status },
				merchant,
				onPay: () => {},
			});
		}
	});

	it("shows pay for overdue invoices with only a pay action", async () => {
		await detailParity({
			invoice: { ...document, status: "overdue" },
			merchant,
			onPay: () => {},
		});
	});

	it("applies label, status and pay label overrides", async () => {
		await detailParity({
			invoice: document,
			merchant,
			onPay: () => {},
			onDownload: () => {},
			payLabel: "Pay now",
			labels: {
				title: "Bill",
				amountDue: "Balance",
				download: "Get PDF",
				quantity: "Units",
			},
			statusLabels: { open: "Unpaid" },
			class: "extra",
		});
	});

	it("renders a merchant logo node", async () => {
		const react = await renderReact(
			createElement(ReactInvoiceDetail, {
				invoice: document,
				merchant: {
					name: "Senly",
					logo: createElement("img", { alt: "", src: "/logo.svg" }),
				},
			}),
		);
		const logo = createRawSnippet(() => ({
			render: () => `<img alt="" src="/logo.svg">`,
		}));
		const svelte = await renderSvelte(InvoiceDetail, {
			invoice: document,
			merchant: { name: "Senly", logo },
		});
		expect(domTree(svelte)).toEqual(domTree(react));
	});
});

describe("InvoiceList behaviour", () => {
	it("selects from the number button exactly once", async () => {
		const onSelect = vi.fn();
		render(InvoiceList, { invoices, onSelect });
		await userEvent.click(
			screen.getByRole("button", { name: "View invoice INV-002" }),
		);
		expect(onSelect).toHaveBeenCalledTimes(1);
		expect(onSelect).toHaveBeenCalledWith("in_2");
	});

	it("selects when the row is clicked", async () => {
		const onSelect = vi.fn();
		render(InvoiceList, { invoices, onSelect });
		await userEvent.click(screen.getByText("$60.00"));
		expect(onSelect).toHaveBeenCalledTimes(1);
		expect(onSelect).toHaveBeenCalledWith("in_3");
	});

	it("marks the selected invoice as current", () => {
		render(InvoiceList, { invoices, onSelect: () => {}, selectedId: "in_1" });
		const current = screen.getByRole("button", {
			name: "View invoice INV-001",
		});
		expect(current.getAttribute("aria-current")).toBe("true");
		expect(current.closest("tr")?.hasAttribute("data-selected")).toBe(true);
	});

	it("renders no buttons without onSelect", () => {
		render(InvoiceList, { invoices });
		expect(screen.queryAllByRole("button")).toHaveLength(0);
	});
});

describe("InvoiceDetail behaviour", () => {
	it("fires download and pay callbacks", async () => {
		const onPay = vi.fn();
		const onDownload = vi.fn();
		render(InvoiceDetail, { invoice: document, merchant, onPay, onDownload });
		await userEvent.click(screen.getByRole("button", { name: "Download PDF" }));
		expect(onDownload).toHaveBeenCalledTimes(1);
		expect(onDownload.mock.calls[0]?.[0]).toBeInstanceOf(MouseEvent);
		expect(onPay).not.toHaveBeenCalled();
		await userEvent.click(screen.getByRole("button", { name: "Pay invoice" }));
		expect(onPay).toHaveBeenCalledTimes(1);
		expect(onPay.mock.calls[0]?.[0]).toBeInstanceOf(MouseEvent);
	});

	it("labels the article with its heading", () => {
		render(InvoiceDetail, { invoice: document, merchant });
		expect(
			screen.getByRole("article", { name: "Invoice INV-002" }),
		).toBeTruthy();
	});
});
