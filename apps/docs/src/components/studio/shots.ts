import versions from "./shot-versions.json";

export interface Shot {
	src: string;
	alt: string;
	width: number;
	height: number;
}

const WIDTH = 2880;
const HEIGHT = 1800;

export function shotSrc(name: keyof typeof versions) {
	return `/studio/shots/${name}.webp?v=${versions[name]}`;
}

function shot(name: keyof typeof versions, alt: string): Shot {
	return {
		src: shotSrc(name),
		alt,
		width: WIDTH,
		height: HEIGHT,
	};
}

export const SHOTS = {
	hero: shot(
		"hero",
		"Studio customer list with contact details, subscriptions, plans and total payments.",
	),
	customers: shot(
		"customers",
		"Hannah Ito’s customer record in Studio with her active subscription and recent invoices.",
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
		"Studio SQL console showing invoice counts, payments, open balances and last invoice dates by customer and currency.",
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
