import { z } from "zod";

import type { SmsSendResult } from "../contract.js";
import { rateLimit, readText } from "../http.js";

const recipient = z.object({
	number: z.string(),
	statusCode: z.int(),
	status: z
		.string()
		.transform((value) => value.replace(/[\s_-]+/g, "").toLowerCase())
		.optional(),
	messageId: z.string().nullish(),
});
const result = z.object({
	SMSMessageData: z.object({ Recipients: z.tuple([recipient]) }),
});
const messageId = z.string().regex(/^\S+$/).max(256);
const labels = new Map<number, string>([
	[100, "processed"],
	[101, "sent"],
	[102, "queued"],
	[401, "riskhold"],
	[402, "invalidsenderid"],
	[403, "invalidphonenumber"],
	[404, "unsupportednumbertype"],
	[405, "insufficientbalance"],
	[406, "userinblacklist"],
	[407, "couldnotroute"],
	[502, "rejectedbygateway"],
]);
const noReceipt = z.object({ SMSMessageData: z.never().optional() });

export async function submission(
	response: Response,
	to: string,
): Promise<SmsSendResult> {
	if (response.status === 429) return rateLimit(response, noReceipt);
	const data = result.safeParse(JSON.parse(await readText(response))).data;
	const record = data?.SMSMessageData.Recipients[0];
	if (!record || record.number !== to) return { type: "unknown" };
	const { statusCode, status } = record;
	const accepted =
		statusCode === 100 || statusCode === 101 || statusCode === 102;
	if (
		status !== undefined &&
		status !== labels.get(statusCode) &&
		!(accepted && status === "success")
	)
		return { type: "unknown" };
	if (accepted) {
		const id = messageId.safeParse(record.messageId);
		if (!id.success) return { type: "unknown" };
		return { type: "accepted", providerMessageId: id.data };
	}
	switch (statusCode) {
		case 402:
			return { type: "rejected", reason: "invalid_sender" };
		case 403:
		case 404:
			return { type: "rejected", reason: "invalid_recipient" };
		case 406:
			return { type: "rejected", reason: "opted_out" };
		case 405:
		case 407:
			return { type: "not_sent", reason: "unavailable" };
		case 401:
		case 502:
			return { type: "rejected", reason: "provider_rejected" };
		default:
			return { type: "unknown" };
	}
}
