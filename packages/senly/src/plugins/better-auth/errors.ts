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
	emailNotVerified: {
		code: "BETTER_AUTH_EMAIL_NOT_VERIFIED",
		message:
			"The authenticated user has not verified this email address, so no customer is created or linked.",
		statusCode: 403,
	},
	customerAlreadyLinked: {
		code: "BETTER_AUTH_CUSTOMER_ALREADY_LINKED",
		message:
			"The customer with this email address is already linked to another user.",
		statusCode: 403,
	},
	webhookUnauthorized: {
		code: "BETTER_AUTH_WEBHOOK_UNAUTHORIZED",
		message: "Missing or invalid webhook signature.",
		statusCode: 401,
	},
});
