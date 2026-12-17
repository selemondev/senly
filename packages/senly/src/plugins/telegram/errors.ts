import { defineSenlyErrors } from "@/core/plugins";

export const telegramErrors = defineSenlyErrors("telegram", {
	webhookUnauthorized: {
		code: "TELEGRAM_WEBHOOK_UNAUTHORIZED",
		message: "Telegram webhook secret token verification failed.",
		statusCode: 403,
	},
	grantInactive: {
		code: "TELEGRAM_GRANT_INACTIVE",
		message: "No eligible Telegram grant for this customer and channel.",
		statusCode: 409,
	},
	linkNotFound: {
		code: "TELEGRAM_LINK_NOT_FOUND",
		message: "Telegram customer link was not found.",
		statusCode: 404,
	},
	linkTokenInvalid: {
		code: "TELEGRAM_LINK_TOKEN_INVALID",
		message: "Telegram account-linking token is invalid or already used.",
		statusCode: 400,
	},
	linkTokenExpired: {
		code: "TELEGRAM_LINK_TOKEN_EXPIRED",
		message: "Telegram account-linking token has expired.",
		statusCode: 410,
	},
	botNotAdmin: {
		code: "TELEGRAM_BOT_NOT_ADMIN",
		message:
			"Telegram bot must be an administrator in the target chat with invite and restrict permissions.",
		statusCode: 403,
	},
	benefitNotFound: {
		code: "TELEGRAM_BENEFIT_NOT_FOUND",
		message: "The specified Senly benefit was not found.",
		statusCode: 404,
	},
	phoneRequired: {
		code: "TELEGRAM_PHONE_REQUIRED",
		message:
			"A valid mobile money phone number is required; provide phoneNumber or ask the user to share their Telegram contact.",
		statusCode: 400,
	},
	initDataInvalid: {
		code: "TELEGRAM_INIT_DATA_INVALID",
		message: "Telegram Mini App initData signature is invalid or expired.",
		statusCode: 403,
	},
	checkoutDisabled: {
		code: "TELEGRAM_CHECKOUT_DISABLED",
		message: "Telegram checkout is disabled in plugin options.",
		statusCode: 403,
	},
	botApiError: {
		code: "TELEGRAM_BOT_API_ERROR",
		message: "Telegram Bot API request failed.",
		statusCode: 502,
	},
});
