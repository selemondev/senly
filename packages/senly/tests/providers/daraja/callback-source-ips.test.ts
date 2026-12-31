import {
	darajaCallbackSourceIps,
	PROVIDER_CATALOG,
} from "@senly/provider/catalog";
import { isAllowedDarajaCallbackIp } from "@senly/provider/daraja/protocol";
import { describe, expect, it } from "vitest";

const BUILT_IN = "196.201.214.200";
const ADDED = "196.201.214.210";

const callbackSourceIssues = (addresses: string) =>
	PROVIDER_CATALOG.flatMap((entry) => entry.networks)
		.flatMap((network) =>
			network.validate(
				{ NODE_ENV: "test", DARAJA_CALLBACK_SOURCE_IPS: addresses },
				{ baseURL: null },
			),
		)
		.filter((issue) => issue.variable === "DARAJA_CALLBACK_SOURCE_IPS");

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
				type: "invalid_variable",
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

const LOCAL_SANDBOX = "http://127.0.0.1:8989";

const apiUrlIssues = (env: Record<string, string>) =>
	PROVIDER_CATALOG.flatMap((entry) => entry.networks)
		.flatMap((network) => network.validate(env, { baseURL: null }))
		.filter((issue) => issue.variable === "DARAJA_API_URL");

describe("DARAJA_API_URL and callback source addresses", () => {
	it.each([LOCAL_SANDBOX, "http://localhost:8989", "http://[::1]:8989"])(
		"accepts loopback callbacks when the API is a local sandbox at %s",
		(apiUrl) => {
			const allowed = darajaCallbackSourceIps({
				NODE_ENV: "development",
				DARAJA_API_URL: apiUrl,
			});

			expect(isAllowedDarajaCallbackIp("127.0.0.1", allowed)).toBe(true);
			expect(isAllowedDarajaCallbackIp("::ffff:127.0.0.1", allowed)).toBe(true);
			expect(isAllowedDarajaCallbackIp("::1", allowed)).toBe(true);
			expect(isAllowedDarajaCallbackIp("10.0.0.7", allowed)).toBe(false);
		},
	);

	it.each([
		["no override", {}],
		["a remote override", { DARAJA_API_URL: "https://daraja-proxy.acme.test" }],
		[
			"a loopback override on a production instance",
			{
				NODE_ENV: "production",
				DARAJA_ENVIRONMENT: "production",
				DARAJA_API_URL: LOCAL_SANDBOX,
			},
		],
	])("refuses loopback callbacks with %s", (_name, env) => {
		const allowed = darajaCallbackSourceIps({ NODE_ENV: "test", ...env });

		expect(isAllowedDarajaCallbackIp("127.0.0.1", allowed)).toBe(false);
		expect(isAllowedDarajaCallbackIp("::1", allowed)).toBe(false);
	});

	it("refuses a local or plain http API URL on a production instance", () => {
		expect(
			apiUrlIssues({
				NODE_ENV: "production",
				DARAJA_ENVIRONMENT: "production",
				DARAJA_API_URL: LOCAL_SANDBOX,
			}),
		).toMatchObject([{ code: "DARAJA_API_URL_LOCAL_IN_PRODUCTION" }]);
		expect(
			apiUrlIssues({
				NODE_ENV: "production",
				DARAJA_ENVIRONMENT: "production",
				DARAJA_API_URL: "https://daraja-proxy.acme.test",
			}),
		).toMatchObject([{ code: "DARAJA_API_URL_INVALID" }]);
	});

	it.each(["not a url", "ftp://127.0.0.1", "http://user:pass@127.0.0.1:8989"])(
		"refuses %s at startup",
		(apiUrl) => {
			expect(
				apiUrlIssues({ NODE_ENV: "test", DARAJA_API_URL: apiUrl }),
			).toMatchObject([{ code: "DARAJA_API_URL_INVALID" }]);
		},
	);
});
