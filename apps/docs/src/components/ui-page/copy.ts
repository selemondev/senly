export const UI_HERO = {
	label: "Senly UI",
	title: "Every billing screen your application needs",
	titleLines: ["Every billing screen", "your application needs"] as const,
	lede: "The components cover checkout, pricing, the customer portal, invoices and usage.",
};

export type ScreenId = "checkout" | "pricing" | "portal" | "invoices" | "usage";

export interface ScreenFeature {
	title: string;
	text: string;
}

export interface ScreenCopy {
	id: ScreenId;
	title: string;
	lede: string;
	features: readonly ScreenFeature[];
}

export const UI_SCREENS: readonly ScreenCopy[] = [
	{
		id: "checkout",
		title: "Checkout",
		lede: "Checkout collects mobile money for purchases and subscriptions.",
		features: [
			{
				title: "Order summary",
				text: "Lists line items, quantities and totals.",
			},
			{ title: "Discount codes", text: "Applies a code before payment." },
			{
				title: "Receipt",
				text: "Shows the amount paid, payment method and reference.",
			},
		],
	},
	{
		id: "pricing",
		title: "Pricing table",
		lede: "The pricing table lists plans with monthly and yearly prices.",
		features: [
			{
				title: "Billing switch",
				text: "Switches between monthly and yearly prices.",
			},
			{
				title: "Recommended plan",
				text: "Highlights one plan with a badge.",
			},
			{
				title: "Current plan",
				text: "Labels the current plan and disables its button.",
			},
		],
	},
	{
		id: "portal",
		title: "Customer portal",
		lede: "The portal shows a customer's plan, payment methods, invoices and usage.",
		features: [
			{ title: "Plan changes", text: "Changes, cancels and resumes plans." },
			{
				title: "Undo",
				text: "Undoes a cancellation or a payment method removal.",
			},
			{ title: "Invoice history", text: "Filters invoices by paid and open." },
		],
	},
	{
		id: "invoices",
		title: "Invoices",
		lede: "The invoice list opens each invoice with its line items and amount due.",
		features: [
			{
				title: "Statuses",
				text: "Marks invoices draft, open, paid, overdue or void.",
			},
			{ title: "Pay button", text: "Shows Pay on open and overdue invoices." },
			{ title: "PDF download", text: "Downloads any invoice as a PDF." },
		],
	},
	{
		id: "usage",
		title: "Usage meters",
		lede: "Usage meters show how much of each plan limit a customer has used.",
		features: [
			{ title: "Limit colours", text: "Turns amber at 80% and red at 100%." },
			{ title: "Upgrade prompt", text: "Offers an upgrade near a limit." },
			{ title: "Usage chart", text: "Charts daily usage over a chosen range." },
		],
	},
];

export const UI_THEMING = {
	id: "theming",
	label: "Theming",
	title: "Brand themes",
	lede: "Every screen takes the brand's colour, corner radius and font, in light and dark mode.",
};

export const UI_CLOSING = {
	id: "get-started",
	label: "Get started",
	title: "12 billing screens for React, Vue and Svelte",
};
