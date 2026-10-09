export interface Shot {
	src: string;
	alt: string;
	width: number;
	height: number;
}

// Captured from the demo at 1440x900 and a device pixel ratio of 2.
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
		"Senly Studio Customers page: 37 sample customers with name, email, subscription status and plan, total paid, phone, external ID and created date, beside a sidebar of API pages from Customers to Webhooks.",
	),
	customers: shot(
		"customers",
		"Senly Studio customer page for Esther Ilako: her email, phone and external ID, an active subscription, invoices INV-1064 (past due), INV-1029 and INV-1008 (paid), and a succeeded payment intent.",
	),
	database: shot(
		"database",
		"Senly Studio table explorer on the customers table: the public schema's tables with estimated row counts in a side panel, and the customer rows with id, payment method, phone, first and last name, email and metadata columns under Filters, Sort and Columns controls.",
	),
	sql: shot(
		"sql",
		"Senly Studio SQL console: a query joining customers to invoices in the editor, and its result rows below with each customer's invoice count, amount paid, open balance and last invoice date.",
	),
	webhooks: shot(
		"webhooks",
		"Senly Studio webhook deliveries, live: each delivery's event, endpoint, status (succeeded, pending, retrying or failed), response code, attempts, duration and next retry or delivery time, under status, endpoint and time filters.",
	),
	usage: shot(
		"usage",
		"Senly Studio meter page for API calls: event name api.call with a sum-of-quantity aggregation, a bar chart of daily usage from Dec 6, 2025 to Jan 4, 2026 with total quantity, events, customers and busiest day above it, and recent usage events by customer with their route and quantity.",
	),
	reference: shot(
		"reference",
		"Senly API Reference on Create a customer: the API's operations grouped by tag in a sidebar, the request body fields in the middle, and a cURL example above a sample 201 response on the right.",
	),
} as const satisfies Record<string, Shot>;

/** Full-screen demo of the real Studio UI, routed by hash. */
export const DEMO_APP_URL = "/studio/app/";
export const DEMO_REFERENCE_URL = "/studio/reference/";

export function demoRoute(route: string): string {
	return `${DEMO_APP_URL}#${route}`;
}
