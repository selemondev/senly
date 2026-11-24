import { Currency } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { servePaymentIntent } from "@/core/payments/attempts/served-intent";
import type { PaymentIntentResponse } from "@/core/schemas";
import type { PaymentAttemptRecord } from "@/core/types/context";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

const intent = partialFake<PaymentIntentResponse>({
	id: "pi_01a13180-f046-7ed4-968b-28aff8815cfc",
	amount: 150_000,
	currency: Currency.KES,
	provider: "DARAJA",
	phone_number: "254708374149",
	last_error: null,
});

const servedWith = (provider: string) =>
	servePaymentIntent(
		{
			internalAdapter: {
				findLatestPaymentAttempts: async () =>
					new Map([
						[
							intent.id,
							partialFake<PaymentAttemptRecord>({
								status: "PENDING",
								provider,
								network: "mpesa",
								payer_identifier: "254711000222",
								last_error: null,
							}),
						],
					]),
			},
			paymentRegistry: createTestPaymentRegistry(),
		},
		intent,
	);

describe("a served KES 1,500 payment intent", () => {
	test("returns provider DARAJA and the phone number of its live attempt", async () => {
		expect(await servedWith("DARAJA")).toMatchObject({
			amount: 150_000,
			provider: "DARAJA",
			phone_number: "254711000222",
		});
	});

	test("keeps its own provider and phone number when the attempt ran on a provider the 2026-08-27 version never published", async () => {
		expect(await servedWith("FUTURE_RAIL")).toMatchObject({
			provider: "DARAJA",
			phone_number: "254708374149",
		});
	});
});
