export interface Shot {
	src: string;
	alt: string;
	width: number;
	height: number;
}

const WIDTH = 2880;
const HEIGHT = 1800;

function shot(name: string, alt: string): Shot {
	return {
		src: `/studio/shots/${name}.webp`,
		alt,
		width: WIDTH,
		height: HEIGHT,
	};
}

export const SHOTS = {
	hero: shot(
		"hero",
		"Studio Customers page showing 37 customers with name, email, subscription, plan, total paid, phone, external ID and created date.",
	),
	customers: shot(
		"customers",
		"Studio customer page for Hannah Ito with an active subscription, invoices, payment methods and balance history.",
	),
	jobs: shot(
		"jobs",
		"Studio Jobs overview showing active, waiting, delayed, failed and completed counts, a 24-hour throughput chart and per-queue status rows.",
	),
	database: shot(
		"database",
		"Studio table explorer showing the customers table, with the schema's tables and row counts in a side panel and Filters, Sort and Columns controls above the rows.",
	),
	sql: shot(
		"sql",
		"Studio SQL console with a query joining customers to invoices and its results: invoice count, amount paid, open balance and last invoice date per customer.",
	),
	webhooks: shot(
		"webhooks",
		"Studio webhook deliveries page with event, endpoint, status, response code, attempts, duration and next retry for each delivery, under status, endpoint and time filters.",
	),
	usage: shot(
		"usage",
		"Studio meter page for API calls with a daily usage chart from Dec 6, 2025 to Jan 4, 2026, totals for quantity, events, customers and busiest day, and recent usage events.",
	),
	reference: shot(
		"reference",
		"API Reference page for Create a customer with operations grouped by tag, the request body fields, a cURL example and a sample 201 response.",
	),
} as const satisfies Record<string, Shot>;

export const DEMO_APP_URL = "/studio/app/index.html";
export const DEMO_REFERENCE_URL = "/studio/reference/index.html";

export function demoRoute(route: string): string {
	return `${DEMO_APP_URL}#${route}`;
}
