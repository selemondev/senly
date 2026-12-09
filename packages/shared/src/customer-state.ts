type SubscriptionStatusValue = "ACTIVE" | "TRIALING" | "PAST_DUE";

export type CustomerState = {
	object: "customer_state";
	customer_id: string;
	version: number;
	generated_at: number;
	benefits: CustomerStateBenefit[];
	limits: CustomerStateLimit[];
	usage_limits: CustomerStateUsageLimit[];
};

export type CustomerStateLimit = {
	key: string;
	limit: number;
	used: number;
	remaining: number;
	source:
		| { kind: "benefit"; benefit_id: string }
		| { kind: "override"; subscription_id: string; override_id: string };
};

/** Usage against one usage alert's limit in the alert's current period; `blocked` means usage past the limit is refused. */
export type CustomerStateUsageLimit = {
	usage_alert_id: string;
	meter_id: string | null;
	meter_slug: string | null;
	subscription_item_id: string | null;
	limit: number;
	usage: number;
	period_start: number;
	blocked: boolean;
};

export type CustomerStateJsonValue =
	| string
	| number
	| boolean
	| null
	| CustomerStateJsonValue[]
	| { [key: string]: CustomerStateJsonValue };

export type CustomerStateGrantProperties = {
	[key: string]: CustomerStateJsonValue;
};

export type CustomerStateGrant = {
	id: string;
	granted_at: number;
	properties: CustomerStateGrantProperties;
	source:
		| {
				kind: "subscription";
				subscription_id: string;
				status: SubscriptionStatusValue;
				current_period_end: number;
				cancel_at_period_end: boolean;
		  }
		| { kind: "payment"; payment_intent_id: string }
		| { kind: "manual"; expires_at: number | null };
};

type Base = {
	benefit_id: string;
	slug: string;
	name: string;
	grants: CustomerStateGrant[];
};

export type CustomerStateBenefit =
	| (Base & { type: "CUSTOM" })
	| (Base & { type: "FEATURE_FLAG"; flag: string })
	| (Base & {
			type: "CREDITS";
			meter_slug: string;
			units: number;
			available: number;
			credits: {
				grant_id: string;
				remaining: number;
				expires_at: number | null;
			}[];
	  })
	| (Base & {
			type: "LICENSE_KEYS";
			license_keys: {
				id: string;
				grant_id: string;
				display_key: string;
				status: "GRANTED" | "REVOKED" | "DISABLED";
				expires_at: number | null;
			}[];
	  })
	| (Base & {
			type: "FILE_DOWNLOADS";
			files: { id: string; filename: string; size: number }[];
	  })
	| (Base & {
			type: "DISCORD" | "GITHUB_REPOSITORY" | "SLACK_CONNECT";
			fulfillments: {
				grant_id: string;
				status: "PENDING" | "DELIVERED" | "FAILED" | "REVOCATION_REQUIRED";
				linked: boolean;
			}[];
	  })
	| (Base & { type: "LIMIT"; key: string; limit: number });

export type BrowserCustomerState = {
	object: "customer_state";
	version: number;
	generated_at: number;
	benefits: {
		slug: string;
		name: string;
		type: CustomerStateBenefit["type"];
		flag?: string;
		credits?: { meter_slug: string; units: number; available: number };
		license_keys?: {
			display_key: string;
			status: "GRANTED" | "REVOKED" | "DISABLED";
			expires_at: number | null;
		}[];
		files?: { filename: string; size: number }[];
		delivery?: {
			status: "PENDING" | "DELIVERED" | "FAILED" | "REVOCATION_REQUIRED";
			linked: boolean;
		}[];
		limit?: { key: string; limit: number };
		current_period_end?: number;
		cancel_at_period_end?: boolean;
	}[];
	limits: {
		key: string;
		limit: number;
		used: number;
		remaining: number;
		overridden: boolean;
	}[];
	usage_limits: {
		meter_slug: string | null;
		limit: number;
		usage: number;
		blocked: boolean;
	}[];
};

type BrowserBenefit = BrowserCustomerState["benefits"][number];

export type CustomerStateCheckResult = {
	allowed: boolean;
	benefit: CustomerStateBenefit | null;
};

export type CustomerStateFlagCheckResult = {
	allowed: boolean;
	benefits: CustomerStateBenefit[];
};

export type CustomerStateUsageCheckResult = {
	allowed: boolean;
	limits: CustomerStateUsageLimit[];
};

/** Finds the benefit with `slug`; `allowed` is true when the customer holds a live grant of it. */
export function check(
	state: CustomerState,
	slug: string,
): CustomerStateCheckResult {
	const benefit = state.benefits.find((entry) => entry.slug === slug) ?? null;
	return { allowed: benefit !== null, benefit };
}

/** Finds the feature-flag benefits that carry `flag`; `allowed` is true when the customer holds a live grant of one. */
export function checkFlag(
	state: CustomerState,
	flag: string,
): CustomerStateFlagCheckResult {
	const benefits = state.benefits.filter(
		(entry) => entry.type === "FEATURE_FLAG" && entry.flag === flag,
	);
	return { allowed: benefits.length > 0, benefits };
}

/** Returns the customer's merged limit for `key` with `used` and `remaining`; `remaining` is negative when `used` passes the limit, and all three are 0 with `source: null` when the customer holds none. */
export function limit(
	state: CustomerState,
	key: string,
): {
	limit: number;
	used: number;
	remaining: number;
	source: CustomerStateLimit["source"] | null;
} {
	const entry = state.limits.find((candidate) => candidate.key === key);
	return entry
		? {
				limit: entry.limit,
				used: entry.used,
				remaining: entry.remaining,
				source: entry.source,
			}
		: { limit: 0, used: 0, remaining: 0, source: null };
}

/** Finds the usage limits on the meter `meterSlug`; `allowed` is false when one of them blocks the meter. */
export function checkUsage(
	state: CustomerState,
	meterSlug: string,
): CustomerStateUsageCheckResult {
	const limits = state.usage_limits.filter(
		(entry) => entry.meter_slug === meterSlug,
	);
	return { allowed: !limits.some((entry) => entry.blocked), limits };
}

/** Returns the state without its ids and grant properties, for the browser. */
export function toBrowserState(state: CustomerState): BrowserCustomerState {
	return {
		object: state.object,
		version: state.version,
		generated_at: state.generated_at,
		benefits: state.benefits.map(toBrowserBenefit),
		limits: state.limits.map((entry) => ({
			key: entry.key,
			limit: entry.limit,
			used: entry.used,
			remaining: entry.remaining,
			overridden: entry.source.kind === "override",
		})),
		usage_limits: state.usage_limits.map((entry) => ({
			meter_slug: entry.meter_slug,
			limit: entry.limit,
			usage: entry.usage,
			blocked: entry.blocked,
		})),
	};
}

function toBrowserBenefit(benefit: CustomerStateBenefit): BrowserBenefit {
	const entry: BrowserBenefit = {
		slug: benefit.slug,
		name: benefit.name,
		type: benefit.type,
	};
	switch (benefit.type) {
		case "FEATURE_FLAG":
			entry.flag = benefit.flag;
			break;
		case "CREDITS":
			entry.credits = {
				meter_slug: benefit.meter_slug,
				units: benefit.units,
				available: benefit.available,
			};
			break;
		case "LICENSE_KEYS":
			entry.license_keys = benefit.license_keys.map((key) => ({
				display_key: key.display_key,
				status: key.status,
				expires_at: key.expires_at,
			}));
			break;
		case "FILE_DOWNLOADS":
			entry.files = benefit.files.map((file) => ({
				filename: file.filename,
				size: file.size,
			}));
			break;
		case "DISCORD":
		case "GITHUB_REPOSITORY":
		case "SLACK_CONNECT":
			entry.delivery = benefit.fulfillments.map((fulfillment) => ({
				status: fulfillment.status,
				linked: fulfillment.linked,
			}));
			break;
		case "LIMIT":
			entry.limit = { key: benefit.key, limit: benefit.limit };
			break;
		case "CUSTOM":
			break;
	}

	let newest: Extract<
		CustomerStateGrant["source"],
		{ kind: "subscription" }
	> | null = null;
	let newestGrantedAt = Number.NEGATIVE_INFINITY;
	for (const grant of benefit.grants) {
		if (
			grant.source.kind === "subscription" &&
			grant.granted_at > newestGrantedAt
		) {
			newest = grant.source;
			newestGrantedAt = grant.granted_at;
		}
	}
	if (newest) {
		entry.current_period_end = newest.current_period_end;
		entry.cancel_at_period_end = newest.cancel_at_period_end;
	}
	return entry;
}
