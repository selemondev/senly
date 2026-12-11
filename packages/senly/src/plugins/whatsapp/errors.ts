import { defineSenlyErrors } from "@/core/plugins";

export const whatsappErrors = defineSenlyErrors("whatsapp", {
	webhookUnauthorized: {
		code: "WHATSAPP_WEBHOOK_UNAUTHORIZED",
		message: "WhatsApp webhook verification failed.",
		statusCode: 403,
	},
	linkNotFound: {
		code: "WHATSAPP_LINK_NOT_FOUND",
		message: "WhatsApp customer link was not found.",
		statusCode: 404,
	},
	invalidPhone: {
		code: "WHATSAPP_INVALID_PHONE",
		message: "Phone number is not a valid mobile money phone number.",
		statusCode: 400,
	},
	customerOptedOut: {
		code: "WHATSAPP_CUSTOMER_OPTED_OUT",
		message: "Customer has opted out of WhatsApp messages.",
		statusCode: 409,
	},
	sessionWindowClosed: {
		code: "WHATSAPP_SESSION_WINDOW_CLOSED",
		message:
			"Meta 24-hour customer service window is closed; send an approved template instead.",
		statusCode: 409,
	},
	checkoutDisabled: {
		code: "WHATSAPP_CHECKOUT_DISABLED",
		message: "WhatsApp checkout is disabled in plugin options.",
		statusCode: 403,
	},
	invoiceOwnershipMismatch: {
		code: "WHATSAPP_INVOICE_OWNERSHIP_MISMATCH",
		message: "Invoice does not belong to the linked WhatsApp customer.",
		statusCode: 403,
	},
	invalidButtonSignature: {
		code: "WHATSAPP_INVALID_BUTTON_SIGNATURE",
		message:
			"WhatsApp quick-reply payment button signature is invalid or expired.",
		statusCode: 403,
	},
	catalogSkuUnmapped: {
		code: "WHATSAPP_CATALOG_SKU_UNMAPPED",
		message:
			"One or more WhatsApp catalog SKUs could not be resolved to an active Senly price.",
		statusCode: 400,
	},
	providerError: {
		code: "WHATSAPP_PROVIDER_ERROR",
		message: "Meta WhatsApp Cloud API request failed.",
		statusCode: 502,
	},
});
