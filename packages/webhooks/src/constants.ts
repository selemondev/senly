export const STANDARD_HEADERS = {
	// Carries the webhook *delivery* id (prefixed `whd_…`), not the event id.
	// Header name kept as the Standard Webhooks `webhook-id` for compatibility.
	ID: "webhook-id",
	TIMESTAMP: "webhook-timestamp",
	SIGNATURE: "webhook-signature",
} as const;

export const SENLY_HEADERS = {
	EVENT_TYPE: "senly-event-type",
	API_VERSION: "senly-version",
	TRIGGER: "senly-trigger",
	ATTEMPT: "senly-attempt",
	ENDPOINT_ID: "senly-endpoint-id",
} as const;

export const SECRET_PREFIX = "whsec_";

export const TOLERANCE_SECONDS = 300;
