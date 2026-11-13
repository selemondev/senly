import { describe, expect, it } from "vitest";

import {
	devApiAccess,
	hasDevApiToken,
	hasTunnelEventsToken,
	PLAYGROUND_TOKEN_TTL_MS,
	playgroundToken,
	tunnelEventsToken,
} from "@/core/security/instance-key";

const SECRET = "whsec_test_playground_token";
const ISSUED_AT = new Date("2026-11-12T09:00:00.000Z");
const bearer = (token: string) => `Bearer ${token}`;
const after = (ms: number) => new Date(ISSUED_AT.getTime() + ms);

describe("playground token", () => {
	it("expires 10 minutes after issue", () => {
		const { expiresAt } = playgroundToken(SECRET, ISSUED_AT);

		expect(PLAYGROUND_TOKEN_TTL_MS).toBe(600_000);
		expect(expiresAt.getTime()).toBe(ISSUED_AT.getTime() + 600_000);
	});

	it("opens the dev API until it expires", () => {
		const { token } = playgroundToken(SECRET, ISSUED_AT);

		expect(hasDevApiToken(bearer(token), SECRET, ISSUED_AT)).toBe(true);
		expect(hasDevApiToken(bearer(token), SECRET, after(599_000))).toBe(true);
		expect(hasDevApiToken(bearer(token), SECRET, after(600_000))).toBe(false);
		expect(hasDevApiToken(bearer(token), SECRET, after(3_600_000))).toBe(false);
	});

	it("is not the long-lived tunnel events token", () => {
		const { token } = playgroundToken(SECRET, ISSUED_AT);

		expect(token).not.toBe(tunnelEventsToken(SECRET));
		expect(hasTunnelEventsToken(bearer(token), SECRET)).toBe(false);
	});

	it("keeps the long-lived token working for the CLI", () => {
		expect(
			hasDevApiToken(
				bearer(tunnelEventsToken(SECRET)),
				SECRET,
				after(3_600_000),
			),
		).toBe(true);
	});

	it("limits the playground token to documented routes and the CLI token to all", () => {
		const { token } = playgroundToken(SECRET, ISSUED_AT);

		expect(devApiAccess(bearer(token), SECRET, ISSUED_AT)).toBe("documented");
		expect(devApiAccess(bearer(token), SECRET, after(600_000))).toBeNull();
		expect(
			devApiAccess(bearer(tunnelEventsToken(SECRET)), SECRET, after(3_600_000)),
		).toBe("all");
		expect(devApiAccess(null, SECRET, ISSUED_AT)).toBeNull();
	});

	it("rejects a forged expiry, a foreign secret and malformed tokens", () => {
		const { token } = playgroundToken(SECRET, ISSUED_AT);
		const [prefix, expires, signature] = token.split(".");
		const extended = `${prefix}.${Number(expires) + 86_400}.${signature}`;

		expect(hasDevApiToken(bearer(extended), SECRET, ISSUED_AT)).toBe(false);
		expect(hasDevApiToken(bearer(token), "another-secret", ISSUED_AT)).toBe(
			false,
		);
		expect(hasDevApiToken(bearer(token), undefined, ISSUED_AT)).toBe(false);
		expect(hasDevApiToken(token, SECRET, ISSUED_AT)).toBe(false);
		expect(hasDevApiToken(null, SECRET, ISSUED_AT)).toBe(false);
		expect(
			hasDevApiToken(bearer(`${prefix}.${expires}`), SECRET, ISSUED_AT),
		).toBe(false);
		expect(
			hasDevApiToken(bearer(`${prefix}.x.${signature}`), SECRET, ISSUED_AT),
		).toBe(false);
		expect(
			hasDevApiToken(
				bearer(`other.${expires}.${signature}`),
				SECRET,
				ISSUED_AT,
			),
		).toBe(false);
	});
});
