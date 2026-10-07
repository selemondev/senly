export type CompareColumnId = "senly" | "psp" | "diy";

export interface CompareColumn {
	id: CompareColumnId;
	label: string;
}

/* Each label and value renders on one line, so keep both short and concrete. */
export interface CompareRow {
	label: string;
	values: Record<CompareColumnId, string>;
}

export interface CompareContent {
	eyebrow: string;
	title: string;
	lede: string;
	columns: CompareColumn[];
	rows: CompareRow[];
	action: { label: string; href: string };
}

/*
 * Paystack and Flutterwave share one column because every value matched.
 * The strongest differences open and close the list, where readers remember them best.
 */
export const COMPARE: CompareContent = {
	eyebrow: "Compare",
	title: "Keep your revenue, your data and your code",
	lede: "Senly next to the alternatives.",
	columns: [
		{ id: "senly", label: "Senly" },
		{ id: "psp", label: "Paystack or Flutterwave" },
		{ id: "diy", label: "Rolling your own" },
	],
	rows: [
		{
			label: "Cut of your revenue",
			values: { senly: "None", psp: "Fee per payment", diy: "None" },
		},
		{
			label: "Usage-based billing",
			values: { senly: "Built in", psp: "Not offered", diy: "You build it" },
		},
		{
			label: "Per-seat pricing",
			values: { senly: "Built in", psp: "Not offered", diy: "You build it" },
		},
		{
			label: "Feature access",
			values: { senly: "Built in", psp: "Not offered", diy: "You build it" },
		},
		{
			label: "Billing screens",
			values: {
				senly: "Built in",
				psp: "Checkout page",
				diy: "You build them",
			},
		},
		{
			label: "Devtool",
			values: {
				senly: "Senly Studio",
				psp: "Their dashboard",
				diy: "You build it",
			},
		},
		{
			label: "Source code",
			values: { senly: "MIT licensed", psp: "Closed", diy: "Your own code" },
		},
		{
			label: "Where your data lives",
			values: {
				senly: "Your database",
				psp: "Their servers",
				diy: "Your database",
			},
		},
	],
	action: { label: "Read the quickstart", href: "/docs" },
};
