/**
 * Refactor notes:
 * - Collapsed repeated ID-prefix stripping logic into one helper.
 * - Kept all prefixing and where-clause behavior unchanged.
 */
import { uuidv7 } from "uuidv7";
import type { Where } from "@/core/types/db/adapter";
export const toUnix = (d: Date | null) =>
	d ? Math.floor(d.getTime() / 1000) : null;
/**
 * Self-describing ID prefixes, one per resource. Every public id Senly returns —
 * in response bodies, webhook headers, and logs — is `${prefix}_${uuid}` so the
 * resource is identifiable from the id alone. The bare uuid is what's stored in
 * the DB (see {@link stripPrefix} / {@link addPrefix}). Keep this map in sync
 * with the `publicIdSchema(...)` validators in `core/schemas`. See WEBHOOKS.md
 * for the webhook-specific convention (`we_` endpoints, `whd_` deliveries).
 */
export const PREFIXES = {
	customers: "cus",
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
	refunds: "ref",
	payment_methods: "pm",
	events: "evt",
	webhook_endpoints: "we",
	webhook_deliveries: "whd",
	transactions: "txn",
	discounts: "di",
	discount_redemptions: "dr",
	checkout_sessions: "cs",
	usage_records: "mbur",
	meters: "mtr",
	usage_events: "uev",
	customer_meter_credit_balances: "cmcb",
	customer_meter_credit_consumptions: "cmcc",
	audit_logs: "al",
	benefits: "ben",
	benefit_grants: "bgr",
	benefit_fulfillments: "bfl",
	benefit_oauth_links: "bol",
	benefit_files: "bfi",
	license_keys: "lk",
	license_key_activations: "lka",
	customer_meter_credits: "cmc",
} as const;

const PREFIX_VALUES: ReadonlySet<string> = new Set(Object.values(PREFIXES));
const UUID_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POSITIVE_INTEGER_RE = /^[1-9]\d*$/;

/**
 * Strip a Senly ID prefix down to its stored identifier.
 *
 * UUID-backed resources strip only a known Senly prefix wrapping a UUID.
 * Invoice line items are the one numeric-ID resource and accept the known
 * `il_` prefix wrapping a positive integer. External provider IDs that contain
 * underscores — for example, an M-Pesa CheckoutRequestID such as
 * `ws_CO_191220191020363925` — and arbitrary `external_id` values remain
 * untouched.
 */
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

const isIdField = (field: string): boolean =>
	field === "id" || field.endsWith("_id");

/**
 * Symmetric counterpart to {@link stripWhereIds} for insert/update payloads:
 * strips Senly id prefixes from `id` / `*_id` column values so callers may pass
 * prefixed ids (e.g. `"cus_…"`) for foreign keys exactly as they can in where
 * clauses. Without this, a prefixed FK value reaches a `uuid` column verbatim
 * and fails with `invalid input syntax for type uuid`. External provider ids
 * are left untouched (see {@link stripPrefix}).
 */
export const stripDataIds = <T extends Record<string, unknown>>(data: T): T => {
	let changed = false;
	const next: Record<string, unknown> = {};
	for (const [field, value] of Object.entries(data)) {
		if (isIdField(field) && typeof value === "string") {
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

export const stripWhereIds = (where: Where[]): Where[] => {
	return where.map((w) => {
		if (!w.field.endsWith("_id") && w.field !== "id") return w;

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
export const addPrefix = (model: keyof typeof PREFIXES, id: string): string => {
	const prefix = PREFIXES[model];
	if (id.startsWith(`${prefix}_`)) return id;
	return `${prefix}_${id}`;
};
export const generateInvoiceNumber = () => {
	const rand = uuidv7().replace(/-/g, "").slice(-8).toUpperCase();
	return `INV-${rand}`;
};
