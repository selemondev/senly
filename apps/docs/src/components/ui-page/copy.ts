export const UI_HERO = {
	label: "Senly UI",
	title: "Every billing screen your application needs",
	titleLines: ["Every billing screen", "your application needs"] as const,
	lede: "Checkout, pricing table, customer portal, invoices and usage meters.",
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
		lede: "Collects mobile money payments for purchases and subscriptions.",
		features: [
			{ title: "Order summary", text: "Line items and quantities" },
			{ title: "Discount codes", text: "Applied before payment" },
			{ title: "Field errors", text: "Shown next to each field" },
			{ title: "Receipt", text: "Amount paid and reference" },
		],
	},
	{
		id: "pricing",
		title: "Pricing table",
		lede: "Lists up to three plans with monthly and yearly prices.",
		features: [
			{ title: "Billing switch", text: "Monthly or yearly, with the saving" },
			{ title: "Recommended plan", text: "One plan highlighted" },
			{ title: "Current plan", text: "Labelled, with its button disabled" },
			{ title: "Plan features", text: "Listed under each price" },
		],
	},
	{
		id: "portal",
		title: "Customer portal",
		lede: "Lets customers manage plans, payment methods and invoices.",
		features: [
			{ title: "Plan changes", text: "Upgrade, downgrade or cancel" },
			{ title: "Undo", text: "After a cancellation or removal" },
			{ title: "Payment methods", text: "Airtel Money and M-Pesa numbers" },
			{ title: "Invoice history", text: "Filtered by paid and open" },
		],
	},
	{
		id: "invoices",
		title: "Invoices",
		lede: "Lists invoices and opens one to pay or download.",
		features: [
			{ title: "Statuses", text: "Draft, open, paid, overdue and void" },
			{ title: "Pay button", text: "On open and overdue invoices" },
			{ title: "PDF download", text: "For every invoice" },
			{ title: "Line items", text: "With discounts and amount due" },
		],
	},
	{
		id: "usage",
		title: "Usage",
		lede: "Shows how much of each limit a customer has used.",
		features: [
			{ title: "Limit colours", text: "Amber at 80%, red at 100%" },
			{ title: "Upgrade prompt", text: "When a limit is close" },
			{ title: "Daily totals", text: "Over 7 or 30 days" },
			{ title: "Reset date", text: "One for every meter" },
		],
	},
];

export const UI_THEMING = {
	id: "theming",
	label: "Theming",
	title: "Every screen themeable to match your brand",
	lede: "Colour, corners and font follow the merchant, in light and dark mode.",
};

export const UI_CLOSING = {
	id: "get-started",
	label: "Get started",
	title: "One package, 12 billing screens",
};
