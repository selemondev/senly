import { toKenyanPhoneNumber } from "@senly/shared";

import { definePaymentMethod } from "../../index";
import {
	KES_MINOR_UNITS_PER_SHILLING,
	MAX_TRANSACTION_MINOR_UNITS,
} from "../protocol/money";

const outboundFailures = {
	insufficient_funds: "1",
	no_response: "1037",
	cancelled: "11",
	wrong_pin: "2001",
};

export const mpesa = definePaymentMethod({
	name: "M-PESA",
	type: "mobile_money",
	simulation: {
		refundFailures: outboundFailures,
		payoutFailures: outboundFailures,
		refundStep: { KES: KES_MINOR_UNITS_PER_SHILLING },
		outcome(payer: string) {
			switch (payer.replace(/^\+/, "")) {
				case "254708000002":
					return "insufficient_funds";
				case "254708000003":
					return "no_response";
				case "254708000004":
					return "cancelled";
				case "254708000005":
					return "wrong_pin";
				default:
					return "success";
			}
		},
		failures: {
			...outboundFailures,
			cancelled: "1032",
		},
		transfer: {
			accepted: "0",
			invalidAccount: "C2B00012",
			invalidAmount: "C2B00013",
			closedAccount: "C2B00014",
		},
	},
	normalizePhone: toKenyanPhoneNumber,
	network: "mpesa",
	currencies: ["KES"],
	amountStep: { KES: KES_MINOR_UNITS_PER_SHILLING },
	minimumAmount: { KES: KES_MINOR_UNITS_PER_SHILLING },
	maximumAmount: { KES: MAX_TRANSACTION_MINOR_UNITS },
	flow: "PUSH_PROMPT",
});
