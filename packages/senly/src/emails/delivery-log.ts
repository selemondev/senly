import type { PublicLogger } from "@senly/logger";
import { EmailDeliveryStatus } from "@senly/shared";

import { stripPrefix } from "@/core/db/utils";
import type { InternalAdapter } from "@/core/types/context";

import type { EmailType } from "./writers";

export interface EmailDeliveryEntry {
	customerId: string;
	type: EmailType;
	recipient: string;
	provider: string | undefined;
	outcome:
		| { sent: true; providerMessageId: string | undefined }
		| { sent: false; error: string };
}

export const recordEmailDelivery = async (
	internalAdapter: Pick<InternalAdapter, "createEmailDelivery">,
	logger: PublicLogger,
	entry: EmailDeliveryEntry,
): Promise<void> => {
	try {
		await internalAdapter.createEmailDelivery({
			customer_id: stripPrefix(entry.customerId),
			type: entry.type,
			recipient: entry.recipient,
			provider: entry.provider ?? null,
			provider_message_id: entry.outcome.sent
				? (entry.outcome.providerMessageId ?? null)
				: null,
			status: entry.outcome.sent
				? EmailDeliveryStatus.SENT
				: EmailDeliveryStatus.FAILED,
			error: entry.outcome.sent ? null : entry.outcome.error,
		});
	} catch (error) {
		logger.error(error instanceof Error ? error : new Error(String(error)), {
			details: {
				operation: "email_delivery_record",
				emailType: entry.type,
				customerId: entry.customerId,
			},
		});
	}
};
