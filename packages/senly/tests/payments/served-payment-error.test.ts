import {
	flushRuntimeLogs,
	initRuntimeLogger,
	type LogDrainRecord,
} from "@senly/logger";
import { describe, expect, test } from "vitest";

import {
	paymentErrorSource,
	withServedPaymentError,
} from "@/core/payments/provider-errors";
import { DARAJA_PROVIDER_ID } from "@/core/providers/daraja";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

describe("served last_error", () => {
	test("rewords a stored M-PESA error with the current wording and keeps its code, provider code and timestamp", () => {
		const served = withServedPaymentError(createTestPaymentRegistry(), {
			provider: DARAJA_PROVIDER_ID,
			last_error: {
				type: "payment_error",
				code: "insufficient_funds",
				message: "Insufficient balance on the customer's account.",
				action: "Ask the customer to top up.",
				provider_code: "1",
				timestamp: "2026-08-30T10:15:00.000Z",
			},
		});

		expect(served.last_error).toEqual({
			type: "payment_error",
			code: "insufficient_funds",
			message: "The customer's M-PESA balance was too low for this payment.",
			action:
				"Show the customer message and offer a new payment once the buyer has topped up M-PESA.",
			agent: {
				retry: "new_payment",
				needs_customer: true,
				instruction:
					"Do not confirm this payment intent again; create a new payment intent with POST /payment_intents when the buyer asks to pay again.",
			},
			url: "https://senly.dev/docs/errors/insufficient-funds",
			provider_code: "1",
			timestamp: "2026-08-30T10:15:00.000Z",
		});
		expect(Object.keys(served.last_error ?? {})).toEqual([
			"type",
			"code",
			"message",
			"action",
			"agent",
			"url",
			"provider_code",
			"timestamp",
		]);
	});

	test("serves a stored value that is not a payment error unchanged", () => {
		const served = withServedPaymentError(createTestPaymentRegistry(), {
			provider: DARAJA_PROVIDER_ID,
			last_error: { message: "Send failed before a code was recorded." },
		});

		expect(served.last_error).toEqual({
			message: "Send failed before a code was recorded.",
		});
	});

	describe("for a provider with no registered wording", () => {
		const neutralWordingLogs = async (read: () => void) => {
			const records: LogDrainRecord[] = [];
			await initRuntimeLogger("served-payment-error-test", {
				drain: (batch) => {
					records.push(...batch);
				},
				pipeline: false,
			});
			read();
			await flushRuntimeLogs();
			return records.filter(
				({ event }) => event.action === "payment_error.neutral_wording",
			).length;
		};

		test("wording a new error logs a warning", async () => {
			const logs = await neutralWordingLogs(() => {
				paymentErrorSource(createTestPaymentRegistry(), {
					provider: "unregistered_provider",
				});
			});
			expect(logs).toBe(1);
		});

		test("serves the stored error exactly as stored and logs nothing", async () => {
			let served: { last_error: unknown } | undefined;
			const lastError = {
				type: "payment_error",
				code: "insufficient_funds",
				message: "Stored provider wording.",
				action: "Stored provider action.",
				provider_code: "1",
				timestamp: "2026-08-30T10:15:00.000Z",
			};
			const logs = await neutralWordingLogs(() => {
				served = withServedPaymentError(createTestPaymentRegistry(), {
					provider: "unregistered_provider",
					last_error: lastError,
				});
			});
			expect(logs).toBe(0);
			expect(served?.last_error).toEqual({
				type: "payment_error",
				code: "insufficient_funds",
				message: "Stored provider wording.",
				action: "Stored provider action.",
				provider_code: "1",
				timestamp: "2026-08-30T10:15:00.000Z",
			});
		});
	});
});
