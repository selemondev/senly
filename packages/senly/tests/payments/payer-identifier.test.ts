import { describe, expect, it } from "vitest";

import { redactEventValue } from "@/core/api/utils/event-schema";
import { paymentIntentResponse } from "@/core/db/adapters/internal/responses/billing";
import { paymentMethodResponse } from "@/core/db/adapters/internal/responses/catalog";
import { resolvedIntentPhone } from "@/core/db/adapters/internal/responses/payment-intent-state";
import { servePaymentIntent } from "@/core/payments/attempts/served-intent";
import {
	maskPayer,
	payerFits,
	phoneNumberOfPayer,
	scrubSensitiveText,
	scrubSensitiveValues,
} from "@/core/payments/payer-identifier";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { redactMaskedPayerPhone } from "@/core/payments/receipt-payer-phone";
import { resolveRetentionOptions } from "@/core/retention";
import { paymentMethodResponseSchema } from "@/core/schemas";
import { payerHash } from "@/core/security/instance-key";
import type { PaymentAttemptRecord } from "@/core/types/context";
import type {
	DbPaymentIntent,
	DbPaymentMethod,
} from "@/core/types/db/schema/db";
import { partialFake } from "@/test-support/partial-fake";

const WALLET = "0x52908400098527886E0F7030069857D2E4169EE7";
const METHOD_ID = "019a0000-0000-7000-8000-000000000001";
const CUSTOMER_ID = "019a0000-0000-7000-8000-000000000002";
const STAMP = new Date("2026-11-26T00:00:00.000Z");

describe("payerFits", () => {
	it.each([
		[
			{ type: "phone", value: "254712345678" },
			{ type: "phone", prefixes: ["2547", "2541"] },
			true,
		],
		[
			{ type: "phone", value: "254612345678" },
			{ type: "phone", prefixes: ["2547", "2541"] },
			false,
		],
		[
			{ type: "address", value: WALLET },
			{ type: "phone", prefixes: ["2547"] },
			false,
		],
		[{ type: "address", value: WALLET }, { type: "address" }, true],
		[{ type: "phone", value: "254712345678" }, { type: "address" }, false],
	] as const)("%o against %o is %s", (payer, rule, fits) => {
		expect(payerFits(payer, rule)).toBe(fits);
	});
});

describe("maskPayer", () => {
	it("shows a phone payer as its local prefix and last four digits", () => {
		expect(maskPayer({ type: "phone", value: "254712343813" })).toBe(
			"07••••3813",
		);
	});

	it("shows a wallet address as its first six and last four characters", () => {
		expect(maskPayer({ type: "address", value: WALLET })).toBe(
			"0x5290••••9EE7",
		);
	});

	it("hides a wallet address of ten characters or fewer completely", () => {
		expect(maskPayer({ type: "address", value: "0x12345678" })).toBe("••••");
	});
});

describe("redactMaskedPayerPhone", () => {
	it.each(["*", "2547*****126", "+2547**1**126"])(
		"preserves the provider mask in %s",
		(phone) => {
			expect(redactMaskedPayerPhone(phone)).toBe(phone);
		},
	);

	it.each(["", "+254712345678", "2547+***126", "2547 ***** 126", "*١"])(
		"hides the entire value for %j",
		(phone) => {
			expect(redactMaskedPayerPhone(phone)).toBe("••••");
		},
	);

	it("hides a malformed phone after 100,000 asterisks", () => {
		expect(redactMaskedPayerPhone(`${"*".repeat(100_000)}x`)).toBe("••••");
	});
});

describe("payerHash", () => {
	it("is the hex HMAC of the type and value under the instance's payer key", () => {
		expect(
			payerHash("payer-test-secret", { type: "phone", value: "+254712345678" }),
		).toBe("3640e75b6ab9e71153fe735e8398ef740ccf3ad33bed96e0c8428d0a22631a02");
	});

	it("gives the same value a different hash under another payer type", () => {
		expect(
			payerHash("payer-test-secret", {
				type: "address",
				value: "+254712345678",
			}),
		).toBe("25cd507ec95ad3b2ea2bc1ce835534da399ce1c680de4fbf8029b4863cbc4a2d");
	});
});

describe("phoneNumberOfPayer", () => {
	it.each([
		[
			{ payer_type: "phone", payer_identifier: "+254712345678" },
			"+254712345678",
		],
		[{ payer_type: "address", payer_identifier: WALLET }, null],
		[{ payer_type: "wallet", payer_identifier: WALLET }, null],
		[{ payer_type: null, payer_identifier: WALLET }, null],
		[{ payer_type: "phone", payer_identifier: "" }, null],
	] as const)("%o returns %o", (payer, expected) => {
		expect(phoneNumberOfPayer(payer)).toBe(expected);
	});
});

describe("paymentMethodResponse", () => {
	const methodRow = (payerType: string, payerIdentifier: string) =>
		partialFake<DbPaymentMethod>({
			id: METHOD_ID,
			customer_id: CUSTOMER_ID,
			payment_provider: "DARAJA",
			payer_type: payerType,
			payer_identifier: payerIdentifier,
			payer_hash: null,
			is_default: true,
			metadata: {},
			deleted: false,
			last_used_at: null,
			deleted_at: null,
			created_at: STAMP,
			updated_at: STAMP,
		});

	it("serves the masked phone display for a phone payer", () => {
		const response = paymentMethodResponse(methodRow("phone", "+254712345678"));

		expect(response.payer).toEqual({ type: "phone", display: "07••••5678" });
		expect(paymentMethodResponseSchema.parse(response).payer).toEqual({
			type: "phone",
			display: "07••••5678",
		});
	});

	it("never serves a raw wallet address in payer", () => {
		const response = paymentMethodResponse(methodRow("address", WALLET));

		expect(response.payer?.type).toBe("address");
		expect(response.payer?.display).not.toBe(WALLET);
		expect(paymentMethodResponseSchema.parse(response).payer?.type).toBe(
			"address",
		);
	});
});

describe("resolvedIntentPhone", () => {
	it("never returns a wallet address from a non-phone attempt", () => {
		expect(
			resolvedIntentPhone(
				{},
				{ payer_type: "address", payer_identifier: WALLET },
			),
		).toBe("");
		expect(
			resolvedIntentPhone(
				{},
				{ payer_type: "phone", payer_identifier: "+254712345678" },
			),
		).toBe("+254712345678");
	});

	it("never serves a raw wallet address in servePaymentIntent latest_attempt payer", async () => {
		const row = partialFake<DbPaymentIntent>({
			id: "1",
			customer_id: CUSTOMER_ID,
			amount: 10_000,
			currency: "KES",
			status: "PROCESSING",
			metadata: {},
			created_at: STAMP,
		});
		const attempt = partialFake<PaymentAttemptRecord>({
			id: "pat_1",
			payment_intent_id: "pi_1",
			provider: "DARAJA",
			network: "mpesa",
			flow: "PUSH_PROMPT",
			status: "STARTED",
			amount: 10_000,
			currency: "KES",
			asset_id: "KES",
			asset_symbol: "KES",
			asset_decimals: 2,
			asset_unit: "cent",
			asset_amount: 10_000n,
			payer_type: "address",
			payer_identifier: WALLET,
			next_action: null,
			last_error: null,
			receipt_id: null,
			expires_at: null,
			created_at: STAMP,
		});
		const served = await servePaymentIntent(
			{
				internalAdapter: {
					findLatestPaymentAttempts: async () => new Map([["pi_1", attempt]]),
					listPaymentAttemptsForIntents: async () => new Map(),
				},
				paymentRegistry: new ProviderRegistry(),
			},
			paymentIntentResponse(row, attempt),
		);
		expect(served.latest_attempt?.payer?.type).toBe("address");
		expect(served.latest_attempt?.payer?.display).not.toBe(WALLET);
	});
});

describe("payer scrubbing, event redaction, and retention options", () => {
	it("scrubs hex addresses case-insensitively inside text and nested structures without corrupting numbers, booleans, or keys", () => {
		const lower = WALLET.toLowerCase();
		const upperPrefix = `0X${WALLET.slice(2)}`;
		expect(scrubSensitiveText(`from ${lower} to merchant`, [WALLET])).toBe(
			"from •••• to merchant",
		);
		expect(
			scrubSensitiveText(`from ${upperPrefix} to merchant`, [WALLET]),
		).toBe("from •••• to merchant");
		const nested = {
			id: "42",
			amount: 25000,
			paid: true,
			external_id: "25000",
			flag_str: "true",
			note: "paid 25000 today",
			from: lower,
			items: [{ payer: upperPrefix, amount: 5000 }],
			unchanged: "ok",
		};
		expect(
			scrubSensitiveValues(nested, [WALLET, "id"], {
				exactValues: ["25000", "true", "42"],
			}),
		).toEqual({
			id: "••••",
			amount: 25000,
			paid: true,
			external_id: "••••",
			flag_str: "••••",
			note: "paid 25000 today",
			from: "••••",
			items: [{ payer: "••••", amount: 5000 }],
			unchanged: "ok",
		});
		const clean = { ok: true, count: 25000 };
		expect(scrubSensitiveValues(clean, [WALLET])).toBe(clean);
	});

	it("redacts payer_identifier, recipient_identifier, and payer_address in event entries", () => {
		const redacted = redactEventValue({
			type: "payment_receipt.settled",
			data: {
				payer_identifier: WALLET,
				recipient_identifier: WALLET,
				payer_address: WALLET,
				payer: { type: "address", display: "0x5290••••9EE7" },
			},
		});
		expect(JSON.stringify(redacted)).not.toContain(WALLET);
		expect(redacted.data).toEqual({
			payer_identifier: "[redacted]",
			recipient_identifier: "[redacted]",
			payer_address: "[redacted]",
			payer: { type: "address", display: "0x5290••••9EE7" },
		});
	});

	it("resolves retention.payerAddressDays with 180 default, 30..3650 bounds, and false opt-out", () => {
		expect(resolveRetentionOptions(undefined).payerAddressDays).toBe(180);
		expect(
			resolveRetentionOptions({ payerAddressDays: 30 }).payerAddressDays,
		).toBe(30);
		expect(
			resolveRetentionOptions({ payerAddressDays: 3650 }).payerAddressDays,
		).toBe(3650);
		expect(
			resolveRetentionOptions({ payerAddressDays: false }).payerAddressDays,
		).toBe(false);

		for (const invalid of [0, -1, 29, 3651, 180.5]) {
			expect(() =>
				resolveRetentionOptions({ payerAddressDays: invalid }),
			).toThrow("retention.payerAddressDays");
		}
	});
});
