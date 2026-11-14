import {
	InvoiceDetail as ReactInvoiceDetail,
	type InvoiceDetailProps as ReactInvoiceDetailProps,
	InvoiceList as ReactInvoiceList,
	type InvoiceListProps as ReactInvoiceListProps,
} from "@senly/react";
import { mount } from "@vue/test-utils";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { h } from "vue";

import {
	InvoiceDetail,
	type InvoiceDetailProps,
	InvoiceList,
	type InvoiceListProps,
} from "../../src/components/usage";
import { expectSameAccessibleDom } from "./dom";

const invoices = [
	{
		id: "in_1",
		number: "INV-0001",
		date: "Jun 1, 2026",
		dueDate: "Jun 15, 2026",
		amount: "KES 4,500.00",
		status: "open" as const,
	},
	{
		id: "in_2",
		number: "INV-0002",
		date: "May 1, 2026",
		amount: "KES 2,000.00",
		status: "paid" as const,
	},
];

const invoiceDocument = {
	number: "INV-0001",
	status: "overdue" as const,
	issuedOn: "Jun 1, 2026",
	dueOn: "Jun 15, 2026",
	billedTo: { name: "Acme Ltd", email: "billing@acme.test" },
	lines: [
		{ label: "Pro plan", quantity: 1, amount: "KES 4,000.00" },
		{ label: "Extra seats", quantity: 2, amount: "KES 1,000.00" },
	],
	subtotal: "KES 5,000.00",
	discount: { label: "Launch discount", amount: "−KES 500.00" },
	total: "KES 4,500.00",
	amountDue: "KES 4,500.00",
};

const compareList = (props: ReactInvoiceListProps & InvoiceListProps) =>
	expectSameAccessibleDom(createElement(ReactInvoiceList, props), () =>
		h(InvoiceList, props),
	);

const compareDetail = (props: ReactInvoiceDetailProps & InvoiceDetailProps) =>
	expectSameAccessibleDom(createElement(ReactInvoiceDetail, props), () =>
		h(InvoiceDetail, props),
	);

describe("InvoiceList parity", () => {
	it("interactive with a selected row and custom labels", async () => {
		await compareList({
			invoices,
			selectedId: "in_1",
			onSelect: () => {},
			labels: { caption: "Billing history" },
			statusLabels: { open: "Due" },
		});
	});

	it("read-only", async () => {
		await compareList({ invoices });
	});

	it("empty", async () => {
		await compareList({
			invoices: [],
			emptyLabel: "No invoices",
		});
	});
});

describe("InvoiceDetail parity", () => {
	it("payable with download, discount and quantities", async () => {
		await compareDetail({
			invoice: invoiceDocument,
			merchant: { name: "Senly", logo: "S" },
			onPay: () => {},
			onDownload: () => {},
		});
	});

	it("paid, without quantities, subtotal or due date", async () => {
		await compareDetail({
			invoice: {
				...invoiceDocument,
				status: "paid",
				dueOn: undefined,
				subtotal: undefined,
				discount: undefined,
				billedTo: { name: "Acme Ltd" },
				lines: [{ label: "Pro plan", amount: "KES 4,000.00" }],
			},
			merchant: { name: "Senly" },
			onPay: () => {},
			payLabel: "Pay",
		});
	});
});

describe("InvoiceList behaviour", () => {
	it("selects once from the row and once from the number button", async () => {
		const onSelect = vi.fn();
		const wrapper = mount(InvoiceList, { props: { invoices, onSelect } });
		await wrapper.findAll("tbody tr")[1]!.trigger("click");
		expect(onSelect).toHaveBeenLastCalledWith("in_2");
		await wrapper.get("button.senly-invoices__open").trigger("click");
		expect(onSelect).toHaveBeenLastCalledWith("in_1");
		expect(onSelect).toHaveBeenCalledTimes(2);
	});

	it("has no buttons and no interactive marker without a listener", () => {
		const wrapper = mount(InvoiceList, { props: { invoices } });
		expect(wrapper.find("button").exists()).toBe(false);
		expect(wrapper.get(".senly-invoices").attributes()).not.toHaveProperty(
			"data-interactive",
		);
	});
});

describe("InvoiceDetail behaviour", () => {
	it("pays and downloads through the bound listeners", async () => {
		const onPay = vi.fn();
		const onDownload = vi.fn();
		const wrapper = mount(InvoiceDetail, {
			props: {
				invoice: invoiceDocument,
				merchant: { name: "Senly" },
				onPay,
				onDownload,
			},
		});
		const [download, pay] = wrapper.findAll("footer button");
		await download!.trigger("click");
		await pay!.trigger("click");
		expect(onDownload).toHaveBeenCalledOnce();
		expect(onPay).toHaveBeenCalledOnce();
	});

	it("hides pay for a paid or void invoice", () => {
		for (const status of ["paid", "void"] as const) {
			const wrapper = mount(InvoiceDetail, {
				props: {
					invoice: { ...invoiceDocument, status },
					merchant: { name: "Senly" },
					onPay: () => {},
				},
			});
			expect(wrapper.find("footer").exists()).toBe(false);
		}
	});
});
