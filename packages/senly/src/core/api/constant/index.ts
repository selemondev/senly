export const commonHeaders = {
	"X-Request-Id": {
		schema: { type: "string" },
		description: "Unique request identifier",
	},
	"X-Api-Version": {
		schema: { type: "string" },
		description: "API version",
	},
};

export const rateLimitHeaders = {
	"X-RateLimit-Limit": {
		schema: { type: "integer" },
		description: "Maximum requests allowed per window",
	},
	"X-RateLimit-Remaining": {
		schema: { type: "integer" },
		description: "Requests remaining in current window",
	},
	"X-RateLimit-Reset": {
		schema: { type: "integer" },
		description: "Unix timestamp when the window resets",
	},
};

export const retryHeaders = {
	"Retry-After": {
		schema: { type: "integer" },
		description: "Seconds to wait before retrying",
	},
};
