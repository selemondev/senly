import { describe, expect, it } from "vitest";

import {
	devApiAccess,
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

	it("opens documented routes until it expires", () => {
		const { token } = playgroundToken(SECRET, ISSUED_AT);

		expect(devApiAccess(bearer(token), SECRET, ISSUED_AT)).toBe("documented");
		expect(devApiAccess(bearer(token), SECRET, after(599_000))).toBe(
			"documented",
		);
		expect(devApiAccess(bearer(token), SECRET, after(600_000))).toBeNull();
		expect(devApiAccess(bearer(token), SECRET, after(3_600_000))).toBeNull();
	});

	it("is not the long-lived tunnel events token", () => {
		const { token } = playgroundToken(SECRET, ISSUED_AT);

		expect(token).not.toBe(tunnelEventsToken(SECRET));
		expect(hasTunnelEventsToken(bearer(token), SECRET)).toBe(false);
	});

	it("keeps the long-lived token opening every route for the CLI", () => {
		expect(
			devApiAccess(bearer(tunnelEventsToken(SECRET)), SECRET, after(3_600_000)),
		).toBe("all");
	});

	it("rejects a forged expiry, a foreign secret and malformed tokens", () => {
		const { token } = playgroundToken(SECRET, ISSUED_AT);
		const [prefix, expires, signature] = token.split(".");
		const extended = `${prefix}.${Number(expires) + 86_400}.${signature}`;

		expect(devApiAccess(bearer(extended), SECRET, ISSUED_AT)).toBeNull();
		expect(devApiAccess(bearer(token), "another-secret", ISSUED_AT)).toBeNull();
		expect(devApiAccess(bearer(token), undefined, ISSUED_AT)).toBeNull();
		expect(devApiAccess(token, SECRET, ISSUED_AT)).toBeNull();
		expect(devApiAccess(null, SECRET, ISSUED_AT)).toBeNull();
		expect(
			devApiAccess(bearer(`${prefix}.${expires}`), SECRET, ISSUED_AT),
		).toBeNull();
		expect(
			devApiAccess(bearer(`${prefix}.x.${signature}`), SECRET, ISSUED_AT),
		).toBeNull();
		expect(
			devApiAccess(bearer(`other.${expires}.${signature}`), SECRET, ISSUED_AT),
		).toBeNull();
	});
});
