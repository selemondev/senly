import {
	defineCallback,
	type CallbackEvent,
	type CallbackRequest,
} from "../index";
import { createRelayPolicy } from "./api/callbacks";
import {
	buildC2BValidationResponse,
	transactionStatusResultSchema,
} from "./api/contracts";
import { readDarajaBody } from "./api/values";
import {
	type createEvidence,
	type ResultNotification,
	validResult,
} from "./records";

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

type Notice = Omit<CallbackEvent, "response" | "reference">;

export function resultCallback(
	enabled: boolean,
	callbackEvidence: Pick<
		ReturnType<typeof createEvidence>,
		"token" | "reference" | "digest"
	>,
	parse: (
		result: ResultNotification,
		reference: string,
	) => Notice | "failed" | null,
) {
	function receive(request: CallbackRequest): CallbackEvent | null {
		if (!enabled) return null;
		const signed = callbackEvidence.reference(request);
		if (!signed) return null;
		const reference = signed.slice(1);
		const response = Response.json({ ResultCode: 0, ResultDesc: "Accepted" });
		const ignored = (
			reason: "timeout" | "interim" | "failed",
		): CallbackEvent => ({
			response,
			eventId: reason + ":" + callbackEvidence.digest("notice", reference),
			facts: [],
		});
		if (signed.startsWith("t")) return ignored("timeout");
		if (!signed.startsWith("r")) return null;
		const parsed = readDarajaBody(
			request.body,
			transactionStatusResultSchema.parse,
		);
		if (!validResult(parsed)) return null;
		if (parsed.Result.ResultType !== 0) return ignored("interim");
		const notification = parse(parsed, reference);
		if (notification === "failed") return ignored("failed");
		return notification && { response, reference, ...notification };
	}

	return {
		urls(url: string, reference: string) {
			const now = new Date();
			const buildCallbackUrl = (type: "r" | "t") => {
				const target = new URL(url);
				target.searchParams.set(
					"t",
					callbackEvidence.token(type + reference, now),
				);
				return target.href;
			};
			return {
				result_url: buildCallbackUrl("r"),
				timeout_url: buildCallbackUrl("t"),
			};
		},
		callback: {
			verify(request: CallbackRequest) {
				try {
					return receive(request) !== null;
				} catch {
					return false;
				}
			},
			handle(request: CallbackRequest) {
				const event = receive(request);
				if (!event) throw new Error("Invalid Daraja result callback.");
				return event;
			},
		},
	};
}
