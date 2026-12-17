export const commonHeaders = {
	"X-Request-Id": {
		schema: { type: "string" },
		description: "Unique request identifier",
	},
	"X-Senly-Version": {
		schema: { type: "string" },
		description: "API version that served the request, such as 2026-11-26",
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
		description: "Time the window resets, in Unix epoch seconds",
	},
};

export const retryHeaders = {
	"Retry-After": {
		schema: { type: "integer" },
		description: "Seconds to wait before retrying",
	},
};

export const startingAfterDescription =
	"A cursor for use in pagination. `starting_after` is an object ID that defines your place in the list. For instance, if you make a list request and receive 100 objects, ending with `obj_foo`, your subsequent call can include `starting_after=obj_foo` in order to fetch the next page of the list.";

export const endingBeforeDescription =
	"A cursor for use in pagination. `ending_before` is an object ID that defines your place in the list. For instance, if you make a list request and receive 100 objects, starting with `obj_bar`, your subsequent call can include `ending_before=obj_bar` in order to fetch the previous page of the list.";

export const limitDescription = "Number of objects to return.";
