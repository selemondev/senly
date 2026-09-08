import { defineSenlyErrors } from "@/core/plugins";

export const betterAuthErrors = defineSenlyErrors("better-auth", {
	noSession: {
		code: "BETTER_AUTH_NO_SESSION",
		message: "No authenticated session was found on the request.",
		statusCode: 401,
	},
	customerNotLinked: {
		code: "BETTER_AUTH_CUSTOMER_NOT_LINKED",
		message: "No customer is linked to the authenticated subject.",
		statusCode: 404,
	},
	customerMissing: {
		code: "BETTER_AUTH_CUSTOMER_MISSING",
		message:
			"The linked customer no longer exists. The link may be stale or the customer was deleted.",
		statusCode: 404,
	},
	webhookUnauthorized: {
		code: "BETTER_AUTH_WEBHOOK_UNAUTHORIZED",
		message: "Missing or invalid webhook signature.",
		statusCode: 401,
	},
});
