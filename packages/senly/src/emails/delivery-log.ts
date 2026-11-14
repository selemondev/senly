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

export interface HeldEmailEntry {
	customerId: string;
	type: EmailType;
	recipient: string;
	testClockId: string;
	data: Record<string, unknown>;
	clockTime: Date;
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
			test_clock_id: null,
			data: null,
			clock_time: null,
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

export const recordHeldEmail = async (
	internalAdapter: Pick<InternalAdapter, "createEmailDelivery">,
	logger: PublicLogger,
	entry: HeldEmailEntry,
): Promise<void> => {
	try {
		await internalAdapter.createEmailDelivery({
			customer_id: stripPrefix(entry.customerId),
			type: entry.type,
			recipient: entry.recipient,
			provider: null,
			provider_message_id: null,
			status: EmailDeliveryStatus.HELD,
			error: null,
			test_clock_id: stripPrefix(entry.testClockId),
			data: entry.data,
			clock_time: entry.clockTime,
		});
	} catch (error) {
		logger.error(error instanceof Error ? error : new Error(String(error)), {
			details: {
				operation: "held_email_record",
				emailType: entry.type,
				customerId: entry.customerId,
				testClockId: entry.testClockId,
			},
		});
	}
};
