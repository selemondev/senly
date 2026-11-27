import { Buffer } from "node:buffer";
import { createHmac, hkdfSync } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createPaymentContext } from "@/core/context/create-payment-context";
import {
	deriveInstanceKey,
	type InstanceKeyPurpose,
	payerHash,
	playgroundToken,
	tunnelEventsToken,
} from "@/core/security/instance-key";
import { openSecret, sealSecret } from "@/core/security/secret-box";
import { signingSecrets } from "@/core/security/webhook-signing";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import { partialFake } from "@/test-support/partial-fake";

const SECRET =
	"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a";

const PURPOSES: readonly {
	purpose: InstanceKeyPurpose;
	salt: string;
	info: string;
}[] = [
	{
		purpose: "field-encryption",
		salt: "senly:secret-box:v1",
		info: "senly:field-encryption:aes-256-gcm",
	},
	{
		purpose: "benefit-portal-token",
		salt: "senly:instance-key:v1",
		info: "senly:benefit-portal-token",
	},
	{
		purpose: "customer-portal-token",
		salt: "senly:instance-key:v1",
		info: "senly:customer-portal-token",
	},
	{
		purpose: "benefit-oauth-state",
		salt: "senly:instance-key:v1",
		info: "senly:benefit-oauth-state",
	},
	{
		purpose: "stk-prompt-limit",
		salt: "senly:instance-key:v1",
		info: "senly:stk-prompt-limit",
	},
	{
		purpose: "tunnel-events",
		salt: "senly:instance-key:v1",
		info: "senly:tunnel-events",
	},
	{
		purpose: "playground-token",
		salt: "senly:instance-key:v1",
		info: "senly:playground-token",
	},
	{
		purpose: "c2b-binding",
		salt: "senly:instance-key:v1",
		info: "senly:c2b-binding",
	},
	{
		purpose: "license-key-lookup",
		salt: "senly:instance-key:v1",
		info: "senly:license-key-lookup",
	},
	{
		purpose: "callback-intake",
		salt: "senly:instance-key:v1",
		info: "senly:callback-intake:aes-256-gcm",
	},
	{
		purpose: "payer-identifier",
		salt: "senly:instance-key:v1",
		info: "senly:payer-identifier",
	},
];

const stubAdapter = (): DBAdapter<SenlyOptions> =>
	partialFake<DBAdapter<SenlyOptions>>({
		id: "stub",
		findMany: async () => [],
	});

describe("SENLY_WEBHOOK_SECRET key derivation parity", () => {
	beforeEach(() => {
		vi.stubEnv("SENLY_WEBHOOK_SECRET", SECRET);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("derives byte-for-byte identical keys across every purpose with only SENLY_WEBHOOK_SECRET set", async () => {
		const ctx = await createPaymentContext(
			stubAdapter(),
			partialFake<SenlyOptions>({
				database: partialFake<SenlyOptions["database"]>({}),
				redis: partialFake<SenlyOptions["redis"]>({ release: async () => {} }),
				baseURL: "https://billing.example.com",
				trustedIpHeaders: ["x-forwarded-for"],
				tax: { vatBasis: "accrual" },
			}),
		);

		expect("secret" in ctx.options).toBe(false);
		expect(ctx.secret).toBe(SECRET);

		for (const { purpose, salt, info } of PURPOSES) {
			const derivedFromEnv = deriveInstanceKey(ctx.secret, purpose);
			const preCutoverReference = new Uint8Array(
				hkdfSync(
					"sha256",
					Buffer.from(SECRET, "utf8"),
					Buffer.from(salt, "utf8"),
					Buffer.from(info, "utf8"),
					32,
				),
			);
			expect(
				Buffer.from(derivedFromEnv).equals(Buffer.from(preCutoverReference)),
			).toBe(true);
		}

		expect(tunnelEventsToken(ctx.secret)).toBe(tunnelEventsToken(SECRET));

		const expectedPayerHash = createHmac(
			"sha256",
			deriveInstanceKey(SECRET, "payer-identifier"),
		)
			.update("phone:+254712345678")
			.digest("hex");
		expect(
			payerHash(ctx.secret, { type: "phone", value: "+254712345678" }),
		).toBe(expectedPayerHash);

		const now = new Date("2026-11-27T12:00:00.000Z");
		expect(playgroundToken(ctx.secret, now)).toEqual(
			playgroundToken(SECRET, now),
		);

		const sealedUnderPreCutoverSecret = sealSecret(
			"whsec_endpoint_secret_payload",
			SECRET,
		);
		expect(openSecret(sealedUnderPreCutoverSecret, ctx.secret)).toBe(
			"whsec_endpoint_secret_payload",
		);

		expect(
			signingSecrets(
				{
					secret_sealed: sealedUnderPreCutoverSecret,
					previous_secret_sealed: null,
					previous_secret_expires_at: null,
				},
				ctx.secret,
				now,
			),
		).toEqual({
			secrets: ["whsec_endpoint_secret_payload"],
			previousUnreadable: false,
		});

		expect(
			signingSecrets(
				{
					secret_sealed: null,
					previous_secret_sealed: null,
					previous_secret_expires_at: null,
				},
				ctx.secret,
				now,
			),
		).toEqual({
			secrets: [SECRET],
			previousUnreadable: false,
		});
	});
});
