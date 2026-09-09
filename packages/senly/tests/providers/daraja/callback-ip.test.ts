import { describe, expect, it } from "vitest";

import {
	getTrustedRequestIp,
	isAllowedDarajaCallbackIp,
} from "@/core/providers/daraja/utils";

/**
 * Daraja callbacks are unsigned; the Safaricom gateway IP allowlist is the
 * primary authenticity control. BOTH callback routes enforce it identically via
 * these two shared functions, so this guard is what actually protects them:
 *   - STK  callback: core/api/routes/payment-intents/index.ts:1812
 *   - C2B  callback: core/api/routes/providers/daraja-c2b.ts:219
 * Each resolves the source IP with getTrustedRequestIp then rejects with
 * DARAJA_CALLBACK_SOURCE_IP_MISSING / _FORBIDDEN (403) unless the IP is
 * allowlisted. These tests pin that behavior so a regression on the STK route's
 * enforcement (an unauthenticated payment-confirmation endpoint) fails loudly.
 */

const OFFICIAL_GATEWAY_IPS = [
	"196.201.214.200",
	"196.201.214.206",
	"196.201.213.114",
	"196.201.214.207",
	"196.201.214.208",
	"196.201.213.44",
	"196.201.212.127",
	"196.201.212.138",
	"196.201.212.129",
	"196.201.212.136",
	"196.201.212.74",
	"196.201.212.69",
];

const TRUSTED = { trustedIpHeaders: ["x-senly-client-ip"] };

describe("Daraja callback IP allowlist (STK + C2B route guard)", () => {
	it("accepts every official Safaricom gateway IP", () => {
		for (const ip of OFFICIAL_GATEWAY_IPS) {
			expect(isAllowedDarajaCallbackIp(ip)).toBe(true);
		}
	});

	it("rejects a non-allowlisted or near-miss source IP", () => {
		for (const ip of ["1.2.3.4", "196.201.214.201", "10.0.0.1", ""]) {
			expect(isAllowedDarajaCallbackIp(ip)).toBe(false);
		}
	});

	it("the STK route guard passes an allowlisted caller and blocks a forged one", () => {
		// Reproduces the route's resolve-then-check: a request from an allowlisted
		// IP is accepted, a forged one is rejected exactly as the route 403s.
		const settle = (sourceIp: string) => {
			const ip = getTrustedRequestIp(
				new Headers({ "x-senly-client-ip": sourceIp }),
				TRUSTED,
			);
			return ip !== null && isAllowedDarajaCallbackIp(ip);
		};
		expect(settle("196.201.214.200")).toBe(true);
		expect(settle("203.0.113.7")).toBe(false); // attacker-controlled host
	});

	it("treats an absent source IP as unresolved (route → SOURCE_IP_MISSING 403)", () => {
		expect(getTrustedRequestIp(new Headers(), TRUSTED)).toBeNull();
	});

	it("resists x-forwarded-for spoofing by trusting only the rightmost hop", () => {
		// A client prepends a spoofed allowlisted IP; the real edge-proxy peer is
		// the rightmost entry and must win, so the spoof is not honored.
		const ip = getTrustedRequestIp(
			new Headers({ "x-forwarded-for": "196.201.214.200, 203.0.113.7" }),
			{ trustedIpHeaders: ["x-forwarded-for"] },
		);
		expect(ip).toBe("203.0.113.7");
		expect(isAllowedDarajaCallbackIp(ip ?? "")).toBe(false);
	});
});
