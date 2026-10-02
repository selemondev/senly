import { describe, expect, it } from "vitest";

import { isAllowedDarajaCallbackIp } from "@/core/providers/daraja/utils";
import { getTrustedRequestIp } from "@/core/utils/request-ip";

// Daraja callbacks are unsigned, so the Safaricom gateway IP allowlist is the main authenticity check.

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
		// The rightmost entry is the real proxy peer, so a prepended spoofed IP is ignored.
		const ip = getTrustedRequestIp(
			new Headers({ "x-forwarded-for": "196.201.214.200, 203.0.113.7" }),
			{ trustedIpHeaders: ["x-forwarded-for"] },
		);
		expect(ip).toBe("203.0.113.7");
		expect(isAllowedDarajaCallbackIp(ip ?? "")).toBe(false);
	});
});
