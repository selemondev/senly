import type * as z from "zod";

import type { CallbackEvent, CallbackRequest } from "../../index";
import { transactionStatusResultSchema } from "../contracts";
import type { createEvidence } from "./evidence";

type Result = z.output<typeof transactionStatusResultSchema>;
type Notice = Omit<CallbackEvent, "response" | "reference">;

export function resultCallback(
	enabled: boolean,
	callbackEvidence: Pick<
		ReturnType<typeof createEvidence>,
		"token" | "reference" | "digest"
	>,
	parse: (result: Result, reference: string) => Notice | "failed" | null,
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
		const callbackText = new TextDecoder("utf-8", { fatal: true }).decode(
			request.body,
		);
		const parsed = transactionStatusResultSchema.parse(
			JSON.parse(callbackText),
		);
		const resultParameters = parsed.Result.ResultParameters?.ResultParameter;
		if (
			Array.isArray(resultParameters) &&
			new Set(resultParameters.map((parameter) => parameter.Key)).size !==
				resultParameters.length
		)
			return null;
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
