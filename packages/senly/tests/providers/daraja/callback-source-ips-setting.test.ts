import { describe, expect, it } from "vitest";

import { activate } from "@/core/providers/activation";
import { mpesaOptions, PROVIDER_CATALOG } from "@/core/providers/catalog";
import { isAllowedDarajaCallbackIp } from "@/core/providers/daraja/utils";
import type { EnvSnapshot } from "@/core/providers/types";

const COLLECT = {
	NODE_ENV: "test",
	DARAJA_CONSUMER_KEY: "ck_acme_7f3a",
	DARAJA_CONSUMER_SECRET: "cs_acme_91bd",
	DARAJA_BUSINESS_SHORT_CODE: "600123",
	DARAJA_PASS_KEY: "pk_acme_c42e",
};

const darajaNetwork = (env: EnvSnapshot) =>
	activate({
		catalog: PROVIDER_CATALOG,
		env,
		baseURL: null,
		storedMode: null,
		peers: {},
		pins: {},
	}).providers[0]?.networks[0];

const fiftyOneAddresses = Array.from(
	{ length: 51 },
	(_, index) => `203.0.113.${index + 1}`,
).join(",");

describe("DARAJA_CALLBACK_SOURCE_IPS", () => {
	it("trusts each listed address when the list is valid", () => {
		const env = {
			...COLLECT,
			DARAJA_CALLBACK_SOURCE_IPS: "203.0.113.7, 198.51.100.20",
		};

		expect(darajaNetwork(env)?.state).toBe("active");
		expect(mpesaOptions(env).callbackSourceIps).toEqual([
			"203.0.113.7",
			"198.51.100.20",
		]);
	});

	it.each([
		["a malformed entry", "203.0.113.7,203.0.113.999"],
		["more than 50 addresses", fiftyOneAddresses],
	])(
		"trusts no extra address and reports invalid_variable for %s",
		(_, value) => {
			const env = { ...COLLECT, DARAJA_CALLBACK_SOURCE_IPS: value };

			expect(darajaNetwork(env)?.reasons).toContainEqual(
				expect.objectContaining({
					kind: "invalid_variable",
					variable: "DARAJA_CALLBACK_SOURCE_IPS",
					code: "DARAJA_CALLBACK_SOURCE_IPS_INVALID",
				}),
			);
			expect(mpesaOptions(env).callbackSourceIps).toEqual([]);
			expect(
				isAllowedDarajaCallbackIp(
					"203.0.113.7",
					mpesaOptions(env).callbackSourceIps,
				),
			).toBe(false);
		},
	);
});
