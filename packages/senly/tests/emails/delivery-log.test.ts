import type { PublicLogger } from "@senly/logger";
import { EmailDeliveryStatus } from "@senly/shared";
import { describe, expect, test, vi } from "vitest";

import {
	recordEmailDelivery,
	recordHeldEmail,
} from "@/core/emails/delivery-log";

const customerId = "cus_01939f2e-8c1d-7a3b-9d4e-0123456789ab";

const setup = (createEmailDelivery = vi.fn().mockResolvedValue({})) => {
	const error = vi.fn();
	const logger = { error } as unknown as PublicLogger;
	return { createEmailDelivery, error, logger };
};

describe("recordEmailDelivery", () => {
	test("stores a sent email with the provider message id", async () => {
		const { createEmailDelivery, logger } = setup();
		await recordEmailDelivery({ createEmailDelivery }, logger, {
			customerId,
			type: "invoice.finalized",
			recipient: "mama@example.test",
			provider: "resend",
			outcome: { sent: true, providerMessageId: "re_123" },
		});
		expect(createEmailDelivery).toHaveBeenCalledExactlyOnceWith({
			customer_id: "01939f2e-8c1d-7a3b-9d4e-0123456789ab",
			type: "invoice.finalized",
			recipient: "mama@example.test",
			provider: "resend",
			provider_message_id: "re_123",
			status: EmailDeliveryStatus.SENT,
			error: null,
			test_clock_id: null,
			data: null,
			clock_time: null,
		});
	});

	test("stores a permanent failure with its error and no message id", async () => {
		const { createEmailDelivery, logger } = setup();
		await recordEmailDelivery({ createEmailDelivery }, logger, {
			customerId,
			type: "invoice.reminder",
			recipient: "mama@example.test",
			provider: undefined,
			outcome: { sent: false, error: "Recipient rejected" },
		});
		expect(createEmailDelivery).toHaveBeenCalledExactlyOnceWith({
			customer_id: "01939f2e-8c1d-7a3b-9d4e-0123456789ab",
			type: "invoice.reminder",
			recipient: "mama@example.test",
			provider: null,
			provider_message_id: null,
			status: EmailDeliveryStatus.FAILED,
			error: "Recipient rejected",
			test_clock_id: null,
			data: null,
			clock_time: null,
		});
	});

	test("logs a storage error and does not throw", async () => {
		const { createEmailDelivery, error, logger } = setup(
			vi.fn().mockRejectedValue(new Error("db down")),
		);
		await expect(
			recordEmailDelivery({ createEmailDelivery }, logger, {
				customerId,
				type: "invoice.paid",
				recipient: "mama@example.test",
				provider: "resend",
				outcome: { sent: true, providerMessageId: undefined },
			}),
		).resolves.toBeUndefined();
		expect(error).toHaveBeenCalledOnce();
	});
});

describe("recordHeldEmail", () => {
	test("stores a held email with its clock, data and clock time", async () => {
		const { createEmailDelivery, logger } = setup();
		const clockTime = new Date("2026-10-13T09:00:00Z");
		await recordHeldEmail({ createEmailDelivery }, logger, {
			customerId,
			type: "subscription.trial_ending",
			recipient: "mama@example.test",
			testClockId: "clock_01939f2e-8c1d-7a3b-9d4e-0123456789cd",
			data: { subscription_id: "sub_1", trial_end: 1_792_000_000 },
			clockTime,
		});
		expect(createEmailDelivery).toHaveBeenCalledExactlyOnceWith({
			customer_id: "01939f2e-8c1d-7a3b-9d4e-0123456789ab",
			type: "subscription.trial_ending",
			recipient: "mama@example.test",
			provider: null,
			provider_message_id: null,
			status: EmailDeliveryStatus.HELD,
			error: null,
			test_clock_id: "01939f2e-8c1d-7a3b-9d4e-0123456789cd",
			data: { subscription_id: "sub_1", trial_end: 1_792_000_000 },
			clock_time: clockTime,
		});
	});

	test("logs a storage error and does not throw", async () => {
		const { createEmailDelivery, error, logger } = setup(
			vi.fn().mockRejectedValue(new Error("db down")),
		);
		await expect(
			recordHeldEmail({ createEmailDelivery }, logger, {
				customerId,
				type: "invoice.paid",
				recipient: "mama@example.test",
				testClockId: "clock_01939f2e-8c1d-7a3b-9d4e-0123456789cd",
				data: {},
				clockTime: new Date(),
			}),
		).resolves.toBeUndefined();
		expect(error).toHaveBeenCalledOnce();
	});
});
