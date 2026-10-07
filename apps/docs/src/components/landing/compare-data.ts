export type CompareColumnId = "senly" | "managed" | "library" | "diy";

export interface CompareColumn {
	id: CompareColumnId;
	label: string;
}

export type CompareMark = "yes" | "no" | "partial";

export interface CompareRow {
	label: string;
	values: Record<CompareColumnId, { mark: CompareMark; note?: string }>;
}

export const COMPARE: {
	eyebrow: string;
	title: string;
	lede: string;
	columns: CompareColumn[];
	rows: CompareRow[];
	action: { label: string; href: string };
} = {
	eyebrow: "Compare",
	title: "How Senly compares",
	lede: "Where Senly differs from a managed billing service, a billing library and billing you build yourself.",
	columns: [
		{ id: "senly", label: "Senly" },
		{ id: "managed", label: "Managed billing service" },
		{ id: "library", label: "Billing library" },
		{ id: "diy", label: "Build it yourself" },
	],
	rows: [
		{
			label: "Your data stays in your database",
			values: {
				senly: { mark: "yes" },
				managed: { mark: "no", note: "Kept on their servers" },
				library: { mark: "yes" },
				diy: { mark: "yes" },
			},
		},
		{
			label: "No share of your revenue",
			values: {
				senly: { mark: "yes" },
				managed: { mark: "no", note: "Usually a cut of each payment" },
				library: { mark: "yes" },
				diy: { mark: "yes" },
			},
		},
		{
			label: "Works with mobile money",
			values: {
				senly: { mark: "yes" },
				managed: { mark: "partial", note: "Only a few support it" },
				library: { mark: "partial", note: "Some do" },
				diy: { mark: "yes", note: "You write each one" },
			},
		},
		{
			label: "Subscriptions, invoices and usage included",
			values: {
				senly: { mark: "yes" },
				managed: { mark: "yes" },
				library: { mark: "partial", note: "Often the payment only" },
				diy: { mark: "no", note: "You build each one" },
			},
		},
		{
			label: "No lost or double-counted payments",
			values: {
				senly: { mark: "yes" },
				managed: { mark: "yes" },
				library: { mark: "partial", note: "Depends on the library" },
				diy: { mark: "partial", note: "Up to you" },
			},
		},
		{
			label: "Ready-made billing screens",
			values: {
				senly: { mark: "yes" },
				managed: { mark: "yes", note: "Hosted on their site" },
				library: { mark: "partial", note: "Some include them" },
				diy: { mark: "no", note: "You design them" },
			},
		},
		{
			label: "Source code you can read and change",
			values: {
				senly: { mark: "yes", note: "MIT licensed" },
				managed: { mark: "no" },
				library: { mark: "partial", note: "Most are open source" },
				diy: { mark: "yes", note: "It's your code" },
			},
		},
		{
			label: "Set up in minutes",
			values: {
				senly: { mark: "yes", note: "One command" },
				managed: { mark: "yes" },
				library: { mark: "partial", note: "Then you add the rest" },
				diy: { mark: "no", note: "Weeks of work" },
			},
		},
	],
	action: { label: "Read the quickstart", href: "/docs" },
};
