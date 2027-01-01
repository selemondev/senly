import { z } from "zod";

import type { SmsSendResult } from "../contract.js";
import { rateLimit, readText } from "../http.js";

export const messageId = z.string().regex(/^[a-zA-Z0-9_-]{1,256}$/);
const accepted = z.object({
	status: z.literal(true),
	responseCode: z.literal("0200"),
	messageId,
});
const noReceipt = z.object({
	status: z.literal(false).optional(),
	responseCode: z.literal("0429").optional(),
	messageId: z.never().optional(),
});
const rejection = z.object({
	status: z.literal(false),
	responseCode: z.enum(["0401", "0402", "0403", "0404", "0409", "0422"]),
	message: z.string().optional(),
	messageId: z.never().optional(),
});

export async function submission(response: Response): Promise<SmsSendResult> {
	if (response.status === 429) return rateLimit(response, noReceipt);
	const body: unknown = JSON.parse(await readText(response));
	const receipt = accepted.safeParse(body);
	if (receipt.success && response.ok)
		return { type: "accepted", providerMessageId: receipt.data.messageId };
	const failure = rejection.safeParse(body);
	if (!failure.success) return { type: "unknown" };
	const { responseCode, message } = failure.data;
	if (responseCode === "0401" || responseCode === "0403")
		return { type: "rejected", reason: "authentication" };
	if (
		responseCode === "0422" &&
		message === "The phone has opted out of messages from this sender."
	)
		return { type: "rejected", reason: "opted_out" };
	return { type: "rejected", reason: "provider_rejected" };
}
