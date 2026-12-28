import { defineProviderError } from "../index";

export const paystackErrors = defineProviderError("paystack", {
	invalidEmail: {
		code: "paystack_invalid_email",
		message: "Paystack requires a valid email address.",
		customerMessage: "Enter a valid email address.",
		action: "Collect a valid email address before starting checkout.",
		match: { collect: ["invalid_email"] },
	},
	invalidCredentials: {
		code: "paystack_invalid_credentials",
		message: "Paystack rejected the credentials.",
		action: "Check PAYSTACK_SECRET_KEY for the current payment mode.",
		match: { collect: [401, 403], refund: [401, 403] },
	},
	refundFailed: {
		code: "paystack_refund_failed",
		message: "Paystack reported that the refund failed.",
		action: "Check the refund in Paystack before requesting another refund.",
		match: { refund: ["failed"] },
	},
	invalidRefund: {
		code: "paystack_invalid_refund",
		message: "Paystack cannot accept this refund request.",
		action:
			"Check the original transaction, refund reference, currency and amount.",
		match: { refund: ["invalid_request"] },
	},
	failed: {
		code: "paystack_payment_failed",
		message: "Paystack reported that the payment failed.",
		customerMessage: "The payment failed. Try another payment option.",
		action: "Offer a new payment attempt.",
		match: { collect: ["failed"] },
	},
	invalidRequest: {
		code: "paystack_invalid_request",
		message: "Paystack cannot accept this payment request.",
		action: "Check the payment details before starting checkout.",
		match: { collect: ["invalid_request"] },
	},
});
