import type * as z from "zod";

import type { CallbackEvent, CallbackRequest } from "../../index";
import { transactionStatusResultSchema } from "../contracts";
import type { createEvidence } from "./evidence";

type Result = z.output<typeof transactionStatusResultSchema>;
type Notice = Omit<CallbackEvent, "response" | "reference">;

export function resultCallback(
	enabled: boolean,
	proof: Pick<
		ReturnType<typeof createEvidence>,
		"token" | "reference" | "digest"
	>,
	parse: (result: Result, reference: string) => Notice | "failed" | null,
) {
	function receive(request: CallbackRequest): CallbackEvent | null {
		if (!enabled) return null;
		const signed = proof.reference(request);
		if (!signed) return null;
		const reference = signed.slice(1);
		const response = Response.json({ ResultCode: 0, ResultDesc: "Accepted" });
		const ignored = (
			reason: "timeout" | "interim" | "failed",
		): CallbackEvent => ({
			response,
			eventId: reason + ":" + proof.digest("notice", reference),
			facts: [],
		});
		if (signed.startsWith("t")) return ignored("timeout");
		if (!signed.startsWith("r")) return null;
		const raw = new TextDecoder("utf-8", { fatal: true }).decode(request.body);
		const parsed = transactionStatusResultSchema.parse(JSON.parse(raw));
		const entries = parsed.Result.ResultParameters?.ResultParameter;
		if (
			Array.isArray(entries) &&
			new Set(entries.map((p) => p.Key)).size !== entries.length
		)
			return null;
		if (parsed.Result.ResultType !== 0) return ignored("interim");
		const notice = parse(parsed, reference);
		if (notice === "failed") return ignored("failed");
		return notice && { response, reference, ...notice };
	}

	return {
		urls(url: string, reference: string) {
			const now = new Date();
			const address = (type: "r" | "t") => {
				const target = new URL(url);
				target.searchParams.set("t", proof.token(type + reference, now));
				return target.href;
			};
			return { result_url: address("r"), timeout_url: address("t") };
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
