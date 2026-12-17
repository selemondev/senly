import type { ReactElement } from "react";

import type { CustomerPortalProps } from "../../src/components/portal/CustomerPortal.svelte";
import {
	domTree,
	renderReact,
	type TreeNode,
	type TreeOptions,
} from "../usage/parity";

export { renderReact, renderSvelte } from "../usage/parity";
const isStringNode = (node: TreeNode | string): node is string =>
	Object.prototype.toString.call(node) === "[object String]";

function normaliseTags(
	nodes: Array<TreeNode | string>,
): Array<TreeNode | string> {
	return nodes.map((node) =>
		isStringNode(node)
			? node
			: {
					...node,
					tag: node.tag.startsWith("number-flow-") ? "number-flow" : node.tag,
					children: normaliseTags(node.children),
				},
	);
}

export function tree(root: Element, options?: TreeOptions) {
	return normaliseTags(domTree(root, options));
}

export async function reactTree(element: ReactElement, options?: TreeOptions) {
	return tree(await renderReact(element), options);
}

export const customer = { name: "Ada Lovelace", email: "ada@example.com" };

export const plans = [
	{
		id: "starter",
		name: "Starter",
		description: "For side projects",
		price: { monthly: 10, yearly: 100 },
		features: ["1 project", "Email support"],
	},
	{
		id: "pro",
		name: "Pro",
		description: "For growing teams",
		price: { monthly: 30, yearly: 300 },
		features: ["10 projects", "Email support", "Usage alerts"],
		highlighted: true,
		badge: "Popular",
	},
	{
		id: "scale",
		name: "Scale",
		price: { monthly: "Custom" },
		features: ["Unlimited projects", "Email support", "Usage alerts"],
		badge: "Talk to us",
	},
] satisfies NonNullable<CustomerPortalProps["plans"]>;

export const invoices = [
	{
		id: "in_1",
		number: "INV-001",
		date: "Jan 1",
		amount: "KES 3,000",
		status: "paid",
	},
	{
		id: "in_2",
		number: "INV-002",
		date: "Feb 1",
		dueDate: "Feb 15",
		amount: "KES 3,000",
		status: "open",
	},
	{
		id: "in_3",
		number: "INV-003",
		date: "Mar 1",
		amount: "KES 3,000",
		status: "overdue",
	},
	{
		id: "in_4",
		number: "INV-004",
		date: "Apr 1",
		amount: "KES 3,000",
		status: "void",
	},
] satisfies NonNullable<CustomerPortalProps["invoices"]>;

export const paymentMethods = [
	{ id: "pm_1", label: "M-Pesa", detail: "+254 •••• 678", isDefault: true },
	{ id: "pm_2", network: { label: "T-Kash" }, detail: "+254 •••• 111" },
] satisfies NonNullable<CustomerPortalProps["paymentMethods"]>;

export const fullProps = {
	customer,
	subscription: {
		planName: "Starter",
		status: "active",
		amount: 10,
		interval: "month",
		renewsOn: "Mar 1, 2026",
	},
	paymentMethods,
	invoices,
	plans,
	usage: [
		{ id: "api", name: "API calls", used: 8200, limit: 10000, unit: "calls" },
		{ id: "seats", name: "Seats", used: 3, unit: "seats" },
		{ id: "storage", name: "Storage", used: 2, limit: 5, unit: "GB" },
	],
	usagePeriod: "Feb 1 – Feb 28",
	usageHistory: {
		data: [
			{ date: "2026-02-01", api: 1200 },
			{ date: "2026-02-02", api: 1800 },
			{ date: "2026-02-03", api: 900 },
		],
		series: [{ key: "api", label: "API calls" }],
	},
	usageCharges: 42,
	upcomingInvoice: {
		date: "Mar 1",
		amount: 52,
		lines: [
			{ label: "Starter plan", amount: 10 },
			{ label: "API overage", amount: 42 },
		],
	},
	plansNote: "Prices exclude VAT.",
	billingDetails: {
		name: "Ada Lovelace",
		email: "billing@example.com",
		phone: "+254 700 000 000",
	},
	invoiceSummary: { paidThisYear: 9000, paidCount: 3, outstanding: 6000 },
	format: { style: "currency", currency: "KES" },
	locales: "en-KE",
} satisfies CustomerPortalProps;
