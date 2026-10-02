export const STANDARD_HEADERS = {
	// Carries the delivery id (whd_…), not the event id; the name stays webhook-id for Standard Webhooks compatibility.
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
