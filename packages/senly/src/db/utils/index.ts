import { isWhereSubquery, type Where } from "@/core/types/db/adapter";

import { holdsPrefixedId } from "../canonical-table-metadata";
export const toUnix = (d: Date | null) =>
	d ? Math.floor(d.getTime() / 1000) : null;
export const PREFIXES = {
	customers: "cus",
	customer_balance_transactions: "cbt",
	credit_notes: "cn",
	agent_identities: "agi",
	agent_authorization_policies: "agp",
	agent_quotes: "agq",
	agent_orders: "ago",
	agent_order_approvals: "aga",
	products: "prod",
	prices: "price",
	subscriptions: "sub",
	subscription_items: "si",
	subscription_seats: "seat",
	subscription_schedules: "ss",
	invoices: "in",
	invoice_line_items: "il",
	payment_intents: "pi",
	payment_attempts: "pat",
	refunds: "ref",
	payouts: "po",
	payment_methods: "pm",
	events: "evt",
	webhook_endpoints: "we",
	webhook_deliveries: "whd",
	transactions: "txn",
	ledger_entries: "le",
	ledger_findings: "lfd",
	discounts: "di",
	discount_codes: "dc",
	discount_redemptions: "dr",
	checkout_sessions: "cs",
	usage_records: "mbur",
	meters: "mtr",
	usage_events: "uev",
	meter_usage_rollups: "mur",
	usage_alerts: "ua",
	customer_meter_credit_balances: "cmcb",
	customer_meter_credit_consumptions: "cmcc",
	customer_meter_credit_adjustments: "cmca",
	audit_logs: "al",
	benefits: "ben",
	benefit_grants: "bgr",
	benefit_fulfillments: "bfl",
	benefit_oauth_links: "bol",
	benefit_files: "bfi",
	license_keys: "lk",
	license_key_activations: "lka",
	customer_meter_credits: "cmc",
	test_clocks: "clock",
	payment_receipts: "rcpt",
	provider_callbacks: "pcb",
	plugin_hook_deliveries: "phd",
	entitlement_overrides: "eov",
	payment_links: "plink",
	vat_bad_debt_reliefs: "vbdr",
	operator_approvals: "oap",
	x402_payments: "x402",
} as const;

export const PORTAL_SESSION_PREFIXES = {
	billing: "cps",
	benefits: "bps",
} as const;

export type PortalSessionKind = keyof typeof PORTAL_SESSION_PREFIXES;

export type PublicIdPrefix =
	| (typeof PREFIXES)[keyof typeof PREFIXES]
	| (typeof PORTAL_SESSION_PREFIXES)[PortalSessionKind];

export const PUBLIC_ID_PREFIXES: readonly PublicIdPrefix[] = [
	...Object.values(PREFIXES),
	...Object.values(PORTAL_SESSION_PREFIXES),
];

const PREFIX_VALUES: ReadonlySet<string> = new Set(PUBLIC_ID_PREFIXES);
export const UUID_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const POSITIVE_INTEGER_RE = /^[1-9]\d*$/;

export const stripPrefix = (id: string): string => {
	const idx = id.indexOf("_");
	if (idx === -1) return id;
	const prefix = id.slice(0, idx);
	const rest = id.slice(idx + 1);
	return PREFIX_VALUES.has(prefix) &&
		(UUID_RE.test(rest) ||
			(prefix === PREFIXES.invoice_line_items &&
				POSITIVE_INTEGER_RE.test(rest)))
		? rest
		: id;
};

export const stripDataIds = <T extends Record<string, unknown>>(
	model: string,
	data: T,
): T => {
	let changed = false;
	const next: Record<string, unknown> = {};
	for (const [field, value] of Object.entries(data)) {
		if (typeof value === "string" && holdsPrefixedId(model, field)) {
			const stripped = stripPrefix(value);
			next[field] = stripped;
			if (stripped !== value) changed = true;
		} else {
			next[field] = value;
		}
	}
	return changed ? (next as T) : data;
};

const stripWhereIdValue = (value: string | number) =>
	typeof value === "string" ? stripPrefix(value) : value;

export const stripWhereIds = (model: string, where: Where[]): Where[] => {
	return where.map((w) => {
		if (isWhereSubquery(w.value)) {
			return {
				...w,
				value: {
					...w.value,
					where: stripWhereIds(w.value.model, w.value.where),
				},
			};
		}

		if (!holdsPrefixedId(model, w.field)) return w;

		if (Array.isArray(w.value)) {
			return {
				...w,
				value: w.value.map(stripWhereIdValue) as string[] | number[],
			};
		}

		if (typeof w.value === "string") {
			return { ...w, value: stripWhereIdValue(w.value) };
		}

		return w;
	}) as Where[];
};
const withPrefix = (prefix: PublicIdPrefix, id: string): string =>
	id.startsWith(`${prefix}_`) ? id : `${prefix}_${id}`;

export const addPrefix = (model: keyof typeof PREFIXES, id: string): string =>
	withPrefix(PREFIXES[model], id);

export const addPortalSessionPrefix = (
	kind: PortalSessionKind,
	id: string,
): string => withPrefix(PORTAL_SESSION_PREFIXES[kind], id);
