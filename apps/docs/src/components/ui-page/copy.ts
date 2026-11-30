export const UI_HERO = {
	label: "Senly UI",
	title: "Every billing screen your application needs",
	titleLines: ["Every billing screen", "your application needs"] as const,
	lede: "Checkout, a pricing table, a customer portal, invoices and usage meters.",
};

export type ScreenId = "checkout" | "pricing" | "portal" | "invoices" | "usage";

export interface ScreenCopy {
	id: ScreenId;
	title: string;
	lede: string;
}

export const UI_SCREENS: readonly ScreenCopy[] = [
	{
		id: "checkout",
		title: "Checkout",
		lede: "Checkout collects mobile money for purchases and subscriptions.",
	},
	{
		id: "pricing",
		title: "Pricing table",
		lede: "The pricing table shows plans with monthly and yearly prices.",
	},
	{
		id: "portal",
		title: "Customer portal",
		lede: "The portal shows a customer's plan, payment methods, invoices and usage.",
	},
	{
		id: "invoices",
		title: "Invoices",
		lede: "The invoices screen opens each invoice with its line items and amount due.",
	},
	{
		id: "usage",
		title: "Usage meters",
		lede: "Usage meters show how much of each plan limit a customer has used.",
	},
];

export const UI_THEMING = {
	id: "theming",
	title: "Brand themes",
	lede: "Every screen uses your brand colour, corner radius and font, in light and dark mode.",
};

export const UI_CLOSING = {
	id: "get-started",
	title: "12 billing screens for React, Vue and Svelte",
	lede: "One package per framework adds checkout, pricing, the customer portal, invoices and usage to your application.",
};
