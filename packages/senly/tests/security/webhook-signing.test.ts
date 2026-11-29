import { extractKey, findWebhookSecretProblem } from "@senly/webhooks";
import { describe, expect, it } from "vitest";

import { cliWebhookSecret } from "@/core/security/instance-key";
import { sealSecret } from "@/core/security/secret-box";
import {
	generateWebhookSecret,
	sealWebhookSecret,
	signingSecrets,
	signsWithInstanceKey,
	WebhookSecretUnreadableError,
} from "@/core/security/webhook-signing";

const ROOT = "5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a";
const OTHER_ROOT = "o".repeat(64);
const NOW = new Date("2026-11-28T12:00:00.000Z");
const IN_WINDOW = new Date("2026-11-28T18:00:00.000Z");

describe("signingSecrets never signs with the root secret", () => {
	it("signs with the endpoint's own secret only", () => {
		const own = generateWebhookSecret();

		const { secrets } = signingSecrets(
			{
				secret_sealed: sealWebhookSecret(own, ROOT),
				previous_secret_sealed: null,
				previous_secret_expires_at: IN_WINDOW,
			},
			ROOT,
			NOW,
		);

		expect(secrets).toEqual([own]);
		expect(secrets).not.toContain(ROOT);
	});

	it("adds the previous own secret inside the window and never the root", () => {
		const current = generateWebhookSecret();
		const previous = generateWebhookSecret();

		const { secrets } = signingSecrets(
			{
				secret_sealed: sealWebhookSecret(current, ROOT),
				previous_secret_sealed: sealWebhookSecret(previous, ROOT),
				previous_secret_expires_at: IN_WINDOW,
			},
			ROOT,
			NOW,
		);

		expect(secrets).toEqual([current, previous]);
		expect(secrets).not.toContain(ROOT);
	});

	it("drops a previous secret that no longer opens instead of falling back to the root", () => {
		const current = generateWebhookSecret();

		expect(
			signingSecrets(
				{
					secret_sealed: sealWebhookSecret(current, ROOT),
					previous_secret_sealed: sealSecret(
						generateWebhookSecret(),
						OTHER_ROOT,
					),
					previous_secret_expires_at: IN_WINDOW,
				},
				ROOT,
				NOW,
			),
		).toEqual({ secrets: [current], previousUnreadable: true });
	});

	it("refuses to sign when the current secret does not open, rather than using the root", () => {
		expect(() =>
			signingSecrets(
				{
					secret_sealed: sealSecret(generateWebhookSecret(), OTHER_ROOT),
					previous_secret_sealed: null,
					previous_secret_expires_at: null,
				},
				ROOT,
				NOW,
			),
		).toThrow(WebhookSecretUnreadableError);
	});
});

describe("cliWebhookSecret", () => {
	it("is a valid whsec_ secret derived from the root, never the root itself", () => {
		const secret = cliWebhookSecret(ROOT);

		expect(secret).toMatch(/^whsec_/);
		expect(findWebhookSecretProblem(secret)).toBeUndefined();
		expect(secret).not.toContain(ROOT);
		expect(cliWebhookSecret(ROOT)).toBe(secret);
		expect(cliWebhookSecret(OTHER_ROOT)).not.toBe(secret);
	});
});

describe("signsWithInstanceKey", () => {
	it("matches the root itself and every whsec_ spelling of its key, and nothing else", () => {
		const rootKey = Buffer.from(extractKey(ROOT));

		expect(signsWithInstanceKey(ROOT, ROOT)).toBe(true);
		expect(signsWithInstanceKey(`whsec_${ROOT}`, ROOT)).toBe(true);
		expect(
			signsWithInstanceKey(`whsec_${rootKey.toString("base64")}`, ROOT),
		).toBe(true);
		expect(signsWithInstanceKey(generateWebhookSecret(), ROOT)).toBe(false);
		expect(signsWithInstanceKey(cliWebhookSecret(ROOT), ROOT)).toBe(false);
		expect(signsWithInstanceKey("not base64 !", ROOT)).toBe(false);
		const padded = Buffer.concat([rootKey, Buffer.alloc(4)]);
		expect(
			signsWithInstanceKey(`whsec_${padded.toString("base64")}`, ROOT),
		).toBe(true);
	});
});
