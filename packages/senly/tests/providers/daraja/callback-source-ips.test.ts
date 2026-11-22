import { ApiError } from "@senly/errors";
import type { PublicLogger } from "@senly/logger";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
	darajaCallbackSourceIps,
	PROVIDER_CATALOG,
} from "@/core/providers/catalog";
import { assertAllowedDarajaCallbackSource } from "@/core/providers/daraja/callback-source";
import {
	installDarajaSettings,
	parseDarajaSettings,
} from "@/core/providers/daraja/settings";
import { isAllowedDarajaCallbackIp } from "@/core/providers/daraja/utils";

const BUILT_IN = "196.201.214.200";
const ADDED = "196.201.214.210";

const warnings: string[] = [];
const logger: PublicLogger = {
	set: () => {},
	info: () => {},
	warn: () => {},
	logWarning: (message) => {
		warnings.push(message);
	},
	error: () => {},
	flush: async () => {},
};

let uninstall = () => {};

const installCallbackSourceIps = (addresses: string) => {
	const env = {
		NODE_ENV: "test",
		DARAJA_CONSUMER_KEY: "ck_acme_7f3a",
		DARAJA_CONSUMER_SECRET: "cs_acme_91bd",
		DARAJA_BUSINESS_SHORT_CODE: "600123",
		DARAJA_PASS_KEY: "pk_acme_c42e",
		DARAJA_CALLBACK_SOURCE_IPS: addresses,
	};
	uninstall = installDarajaSettings(env, parseDarajaSettings(env));
};

const callbackSourceIssues = (addresses: string) =>
	PROVIDER_CATALOG.flatMap((entry) => entry.networks)
		.flatMap((network) =>
			network.validate(
				{ NODE_ENV: "test", DARAJA_CALLBACK_SOURCE_IPS: addresses },
				{ baseURL: null },
			),
		)
		.filter((issue) => issue.variable === "DARAJA_CALLBACK_SOURCE_IPS");

beforeEach(() => {
	warnings.length = 0;
});

afterEach(() => {
	uninstall();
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
		installCallbackSourceIps(ADDED);
		const context = { logger };

		expect(() =>
			assertAllowedDarajaCallbackSource(context, ADDED),
		).not.toThrow();
		expect(() =>
			assertAllowedDarajaCallbackSource(context, BUILT_IN),
		).not.toThrow();
		expect(warnings).toEqual([]);
	});

	it("refuses an unknown address with a 403 and a log line that names it", () => {
		installCallbackSourceIps("");
		const context = { logger };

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
		expect(warnings[0]).toContain("DARAJA_CALLBACK_SOURCE_IPS");
	});
});

describe("DARAJA_CALLBACK_SOURCE_IPS", () => {
	it("returns the listed addresses and an empty list when nothing is set", () => {
		expect(darajaCallbackSourceIps({})).toEqual([]);
		expect(
			darajaCallbackSourceIps({ DARAJA_CALLBACK_SOURCE_IPS: ADDED }),
		).toEqual([ADDED]);
		expect(callbackSourceIssues(ADDED)).toEqual([]);
	});

	it.each([
		["a hostname", "gateway.safaricom.co.ke"],
		["an octet above 255", "196.201.214.256"],
		["three octets", "196.201.214"],
		["a leading zero", "196.201.214.010"],
		["a CIDR range", "196.201.214.0/24"],
		["an IPv6 address", "2001:db8::1"],
	])("refuses %s at startup and names the variable", (_name, address) => {
		expect(callbackSourceIssues(address)).toMatchObject([
			{
				kind: "invalid_variable",
				variable: "DARAJA_CALLBACK_SOURCE_IPS",
				code: "DARAJA_CALLBACK_SOURCE_IPS_INVALID",
			},
		]);
	});

	it("refuses more than 50 addresses", () => {
		const addresses = Array.from(
			{ length: 51 },
			(_, index) => `10.0.0.${index}`,
		).join(",");

		expect(callbackSourceIssues(addresses)).toMatchObject([
			{ code: "DARAJA_CALLBACK_SOURCE_IPS_INVALID" },
		]);
	});
});
