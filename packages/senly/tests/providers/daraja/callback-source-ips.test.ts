import { ApiError, SenlyError } from "@senly/errors";
import type { PublicLogger } from "@senly/logger";
import { beforeEach, describe, expect, it } from "vitest";

import {
	assertAllowedDarajaCallbackSource,
	resolveDarajaCallbackSourceIps,
} from "@/core/providers/daraja/callback-source";
import { isAllowedDarajaCallbackIp } from "@/core/providers/daraja/utils";

const BUILT_IN = "196.201.214.200";
const ADDED = "196.201.214.210";

const warnings: string[] = [];
// SAFETY: the check calls only logWarning on the logger.
const logger = {
	logWarning: (message: string) => {
		warnings.push(message);
	},
} as unknown as PublicLogger;

beforeEach(() => {
	warnings.length = 0;
});

describe("daraja.callbackSourceIps", () => {
	it("passes an added address and still passes a built-in address", () => {
		expect(isAllowedDarajaCallbackIp(ADDED, [ADDED])).toBe(true);
		expect(isAllowedDarajaCallbackIp(BUILT_IN, [ADDED])).toBe(true);
	});

	it("refuses the added address when the option is empty", () => {
		expect(isAllowedDarajaCallbackIp(ADDED)).toBe(false);
		expect(isAllowedDarajaCallbackIp(ADDED, [])).toBe(false);
	});

	it("passes an added address that arrives as an IPv4-mapped IPv6 address", () => {
		expect(isAllowedDarajaCallbackIp(`::ffff:${ADDED}`, [ADDED])).toBe(true);
	});

	it("refuses an address next to an added one", () => {
		expect(isAllowedDarajaCallbackIp("196.201.214.211", [ADDED])).toBe(false);
	});
});

describe("assertAllowedDarajaCallbackSource", () => {
	it("accepts an added address and a built-in address without logging", () => {
		const context = {
			options: { daraja: { callbackSourceIps: [ADDED] } },
			logger,
		};

		expect(() =>
			assertAllowedDarajaCallbackSource(context, ADDED),
		).not.toThrow();
		expect(() =>
			assertAllowedDarajaCallbackSource(context, BUILT_IN),
		).not.toThrow();
		expect(warnings).toEqual([]);
	});

	it("refuses an unknown address with a 403 and a log line that names it", () => {
		const context = { options: {}, logger };

		let refusal: unknown;
		try {
			assertAllowedDarajaCallbackSource(context, "203.0.113.7");
		} catch (error) {
			refusal = error;
		}

		expect(refusal).toBeInstanceOf(ApiError);
		expect(refusal).toMatchObject({
			statusCode: 403,
			errorCode: "DARAJA_CALLBACK_SOURCE_IP_FORBIDDEN",
		});
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain("203.0.113.7");
		expect(warnings[0]).toContain("daraja.callbackSourceIps");
	});
});

describe("resolveDarajaCallbackSourceIps", () => {
	it("returns the listed addresses and an empty list when nothing is set", () => {
		expect(resolveDarajaCallbackSourceIps(undefined)).toEqual([]);
		expect(
			resolveDarajaCallbackSourceIps({ callbackSourceIps: [ADDED] }),
		).toEqual([ADDED]);
	});

	it.each([
		["a hostname", "gateway.safaricom.co.ke"],
		["an octet above 255", "196.201.214.256"],
		["three octets", "196.201.214"],
		["a leading zero", "196.201.214.010"],
		["a CIDR range", "196.201.214.0/24"],
		["an IPv6 address", "2001:db8::1"],
		["spaces", " 196.201.214.210"],
	])("refuses %s at startup and names it", (_name, address) => {
		expect(() =>
			resolveDarajaCallbackSourceIps({ callbackSourceIps: [address] }),
		).toThrow(SenlyError);
		expect(() =>
			resolveDarajaCallbackSourceIps({ callbackSourceIps: [address] }),
		).toThrow(`"${address}"`);
	});

	it("refuses more than 50 addresses", () => {
		const addresses = Array.from(
			{ length: 51 },
			(_, index) => `10.0.0.${index}`,
		);

		expect(() =>
			resolveDarajaCallbackSourceIps({ callbackSourceIps: addresses }),
		).toThrow("lists 51 addresses");
	});
});
