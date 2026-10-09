export type RouteId =
	| "customers"
	| "subscriptions"
	| "invoices"
	| "usage"
	| "events"
	| "webhooks"
	| "logs"
	| "tables"
	| "sql";

export interface NavItem {
	id: RouteId;
	label: string;
	/** Second key of the real Studio's `G`-then-letter shortcut. */
	goKey: string;
}

interface NavGroup {
	label: string;
	items: readonly NavItem[];
}

/** Mirrors the groups, labels and go-keys of `packages/studio/ui/src/shell/nav.ts`. */
export const NAV_GROUPS: readonly NavGroup[] = [
	{
		label: "API",
		items: [
			{ id: "customers", label: "Customers", goKey: "C" },
			{ id: "subscriptions", label: "Subscriptions", goKey: "S" },
			{ id: "invoices", label: "Invoices", goKey: "I" },
			{ id: "usage", label: "Usage", goKey: "U" },
			{ id: "events", label: "Events", goKey: "E" },
			{ id: "webhooks", label: "Webhooks", goKey: "W" },
		],
	},
	{ label: "System", items: [{ id: "logs", label: "Logs", goKey: "L" }] },
	{
		label: "Database",
		items: [
			{ id: "tables", label: "Tables", goKey: "B" },
			{ id: "sql", label: "SQL", goKey: "Q" },
		],
	},
];

/** Every replica view takes these props, whether it sits in the full replica or stands alone. */
export interface ViewProps {
	/** Moves the enclosing replica to another page; absent when the view stands alone. */
	navigate?: (route: RouteId) => void;
}

export type Tone = "success" | "warning" | "danger" | "neutral" | "info";

/** Minor units, like the real Studio. */
export type Money = { amount: number; currency: "KES" };

export interface Customer {
	id: string;
	name: string;
	email: string;
	phone: string;
	createdAt: string;
}

export type SubscriptionStatus =
	| "ACTIVE"
	| "TRIALING"
	| "PAST_DUE"
	| "CANCELED";

export interface Subscription {
	id: string;
	customerId: string;
	plan: string;
	price: Money;
	interval: "month" | "year";
	status: SubscriptionStatus;
	currentPeriodEnd: string;
	canceledAt: string | null;
}

export type InvoiceStatus =
	| "DRAFT"
	| "OPEN"
	| "PAID"
	| "VOID"
	| "UNCOLLECTIBLE";

export interface InvoiceLine {
	description: string;
	quantity: number;
	unitAmount: Money;
}

export interface Invoice {
	id: string;
	number: string;
	customerId: string;
	subscriptionId: string | null;
	status: InvoiceStatus;
	subtotal: Money;
	tax: Money;
	total: Money;
	lines: readonly InvoiceLine[];
	dueAt: string;
	paidAt: string | null;
	createdAt: string;
}

/** One database column value as Studio's table explorer prints it. */
export type Cell = string | number | boolean | null;

export interface Column {
	name: string;
	/** Postgres type label, e.g. `uuid`, `int8`, `invoice_status`, `timestamptz`. */
	type: string;
}

export interface DbTable {
	name: string;
	rowCount: number;
	columns: readonly Column[];
	rows: readonly (readonly Cell[])[];
}

export interface StudioEvent {
	id: string;
	type: string;
	objectId: string;
	createdAt: string;
	/** Pretty-printed JSON shown in the payload panel. */
	payload: string;
}

export type DeliveryStatus =
	| "PENDING"
	| "PROCESSING"
	| "SUCCEEDED"
	| "FAILED"
	| "RETRYING";

/** Real deliveries keep only the last attempt's code and timing; there is no attempts history. */
export interface Delivery {
	id: string;
	eventId: string;
	eventType: string;
	url: string;
	status: DeliveryStatus;
	attempts: number;
	statusCode: number | null;
	responseTimeMs: number | null;
	responseBody: string | null;
	trigger: "SYSTEM" | "MANUAL" | "RETRY";
	createdAt: string;
	lastAttemptAt: string;
}

export interface Meter {
	id: string;
	name: string;
	eventName: string;
	aggregation: "sum" | "count" | "max";
	property: string | null;
	active: boolean;
	createdAt: string;
}

export interface UsageEvent {
	id: string;
	meterId: string;
	customerId: string;
	quantity: number;
	timestamp: string;
}

type LogLevel = "info" | "warn" | "error";

export interface LogLine {
	id: string;
	at: string;
	level: LogLevel;
	message: string;
	/** Source module, e.g. `billing.invoices`. */
	scope: string;
}

export interface PlanNode {
	/** e.g. `Hash Join`, `Index Scan using invoices_customer_id_idx on invoices`. */
	label: string;
	cost: string;
	rows: number;
	ms: number;
	children: readonly PlanNode[];
}

export interface SavedQuery {
	id: string;
	label: string;
	sql: string;
	columns: readonly Column[];
	rows: readonly (readonly Cell[])[];
	plan: PlanNode | null;
	durationMs: number;
}
