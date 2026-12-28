import * as z from "zod";

import { parseStkCallbackBody, stkCallbackSchema } from "./contracts";

const stkCallbackSummarySchema = z.object({
	checkout_request_id: z.string(),
	provider_receipt_number: z.string().min(1).optional(),
});

type StkCallbackReport = z.output<typeof stkCallbackSummarySchema>;

const stkCallbackReport = (rawPayload: string): StkCallbackReport | null => {
	const payload: unknown = JSON.parse(rawPayload);
	const summary = stkCallbackSummarySchema.safeParse(payload);
	if (summary.success) return summary.data;
	if (!stkCallbackSchema.safeParse(payload).success) return null;
	const callback = parseStkCallbackBody(payload);
	return {
		checkout_request_id: callback.checkout_request_id,
		provider_receipt_number: callback.provider_receipt_number,
	};
};

export const stkCallbackReceiptNumber = (rawPayload: string): string | null =>
	stkCallbackReport(rawPayload)?.provider_receipt_number ?? null;
