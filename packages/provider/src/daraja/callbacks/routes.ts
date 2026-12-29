import { defineCallback } from "../../index";
import { buildC2BValidationResponse } from "../contracts";
import { createRelayPolicy } from "../protocol/callbacks";

function automaticEvent(path: string) {
	return defineCallback({
		type: "event",
		method: "POST",
		path,
		automatic: true,
	});
}

export const routes = {
	stk: automaticEvent("/stk"),
	reversal: automaticEvent("/reversal"),
	payout: automaticEvent("/payout"),
	balance: automaticEvent("/balance"),
	c2bValidation: defineCallback({
		type: "validation",
		method: "POST",
		path: "/c2b/validation",
	}),
	c2bConfirmation: defineCallback({
		type: "event",
		method: "POST",
		path: "/c2b/confirmation",
	}),
};

export function relayFor(sourceIps: readonly string[]) {
	const relayPolicy = createRelayPolicy(sourceIps);
	return {
		c2bValidation: {
			delivery: "validation" as const,
			allowedIps: relayPolicy.allowedIps,
			label: relayPolicy.label,
			rejectionBody: JSON.stringify(
				buildC2BValidationResponse({ accepted: false }),
			),
		},
		c2bConfirmation: relayPolicy,
		stk: relayPolicy,
		reversal: relayPolicy,
		payout: relayPolicy,
		balance: relayPolicy,
	};
}
