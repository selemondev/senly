import { SecretInOptionsError } from "@senly/errors";
import { env } from "@senly/provider";
import { daraja } from "@senly/provider/daraja";
import { evm } from "@senly/provider/evm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createPaymentContext } from "@/core/context/create-payment-context";
import { initSenly } from "@/core/init/base";
import { guardSenlyOptions } from "@/core/init/option-guard";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import { partialFake } from "@/test-support/partial-fake";

const RUNTIME = Symbol.for("senly.runtime");
const VALID_SECRET = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;

const neverInit = () => new Promise<never>(() => {});

const start = <Extra>(extra: Extra) => {
	// SAFETY: the context never resolves, so nothing reads the stub database or Redis client.
	const base = {
		version: "2026-11-26",
		database: {},
		redis: {},
		baseURL: "http://localhost:3000",
	} as SenlyOptions;
	return initSenly(Object.assign(base, extra), neverInit);
};

const refusalOf = <Extra>(extra: Extra) => {
	try {
		start(extra);
	} catch (error) {
		if (error instanceof SecretInOptionsError) return error;
		throw error;
	}
	throw new Error("createSenly started");
};

describe("createSenly option guard", () => {
	test("refuses a missing SMS send function or an invalid callback handler at startup", () => {
		expect(() => start({ sms: {} })).toThrow("Configure sms");
		expect(() =>
			start({
				sms: { send: async () => ({ type: "accepted" }), handler: "invalid" },
			}),
		).toThrow("Configure sms");
	});
	test("points to the invalid provider before initializing queues", () => {
		const provider = {
			id: "local",
			connect() {
				throw new Error("unexpected connection");
			},
		};
		expect(() => start({ sms: [] })).toThrow("at least one provider");
		expect(() =>
			start({ sms: [provider, { send: async () => ({ type: "accepted" }) }] }),
		).toThrow("sms[1]");
		expect(() => start({ sms: [provider, provider] })).toThrow(
			'Duplicate SMS provider "local"',
		);
		expect(() => start({ sms: { ...provider, send: null } })).toThrow(
			"Configure sms",
		);
	});
	test("accepts transfer metadata and rejects an inline RPC credential", () => {
		const provider = evm();
		expect(() =>
			guardSenlyOptions(
				partialFake<SenlyOptions>({ providers: { evm: provider } }),
			),
		).not.toThrow();
		const invalid = { ...provider, rpcUrl: "https://example.invalid/private" };
		expect(() =>
			guardSenlyOptions(
				partialFake<SenlyOptions>({ providers: { evm: invalid } }),
			),
		).toThrow(SecretInOptionsError);
	});

	beforeEach(() => {
		// SAFETY: the runtime scope is written only by runtime/instance.ts, always as { warned: Set<string> }.
		(globalThis as Record<symbol, { warned: Set<string> }>)[
			RUNTIME
		]?.warned.clear();
		vi.stubEnv("NODE_ENV", "development");
		vi.stubEnv("SENLY_STUDIO", "");
		vi.stubEnv("SENLY_SECRET", VALID_SECRET);
		vi.stubEnv("DARAJA_CONSUMER_KEY", "key");
		vi.stubEnv("DARAJA_CONSUMER_SECRET", "secret");
		vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "174379");
		vi.stubEnv("DARAJA_PASS_KEY", "pass");
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	test("validates the webhook timeout and alert destination before starting workers", () => {
		for (const timeoutMs of [0, -1, 1.5, 30001, Number.NaN])
			expect(() => start({ webhooks: { timeoutMs } })).toThrow(
				"webhooks.timeoutMs",
			);
		expect(() =>
			start({ webhooks: { alertEmail: "ops@example.com" } }),
		).toThrow("email adapter");
		expect(() => start({ webhooks: { timeoutMs: 30000 } })).not.toThrow();
	});

	test("an apiKey option is refused without printing its value", () => {
		const error = refusalOf({ apiKey: "x" });

		expect(error.errorCode).toBe("SECRET_IN_OPTIONS");
		expect(error.statusCode).toBe(500);
		expect(error.context).toEqual({
			path: "apiKey",
			reason: "secret_name",
			env: null,
		});
		expect(error.message).not.toContain("x");
		expect(JSON.stringify(error.context)).not.toContain("x");
	});

	test.each([
		[
			{ invoices: { seller: { name: "Acme", apiToken: "t" } } },
			"invoices.seller.apiToken",
			null,
		],
		[
			{ telemetry: { "Signing_Pass-Phrase": "p" } },
			"telemetry.Signing_Pass-Phrase",
			null,
		],
		[
			{ logger: { enrichers: [{ facilitatorUrl: "u" }] } },
			"logger.enrichers[0].facilitatorUrl",
			"SENLY_X402_FACILITATOR_URL",
		],
	])("a nested secret-named key is refused at %#", (options, path, env) => {
		expect(refusalOf(options).context).toEqual({
			path,
			reason: "secret_name",
			env,
		});
	});

	test("a URL with a password is refused without printing the password", () => {
		const error = refusalOf({
			trustedOrigins: ["https://admin:hunter2@pay.example.com"],
		});

		expect(error.context).toEqual({
			path: "trustedOrigins[0]",
			reason: "url_userinfo",
			env: null,
		});
		expect(error.message).not.toContain("hunter2");
		expect(error.message).not.toContain("admin");
	});

	test("an unknown option is refused with no variable to set", () => {
		expect(refusalOf({ currency: "KES" }).context).toEqual({
			path: "currency",
			reason: "unknown_option",
			env: null,
		});
	});

	test("an unregistered provider gets no environment hint", () => {
		expect(refusalOf({ daraja: {} }).context).toEqual({
			path: "daraja",
			reason: "unknown_option",
			env: null,
		});
		const error = refusalOf({ consumerKey: "private-value" });
		expect(error.context).toEqual({
			path: "consumerKey",
			reason: "secret_name",
			env: null,
		});
		expect(error.message).not.toContain("private-value");
	});

	test("the registered provider declares the environment variable for an inline secret", () => {
		const error = refusalOf({
			consumerKey: "private-value",
			providers: { mobile: daraja() },
		});
		expect(error.context).toEqual({
			path: "consumerKey",
			reason: "secret_name",
			env: "DARAJA_CONSUMER_KEY",
		});
		expect(error.message).not.toContain("private-value");
	});

	test("nested options use a unique provider hint and never guess between providers", () => {
		const shop = {
			...daraja(),
			config: { consumerKey: env.secret("SHOP_CONSUMER_KEY") },
		};
		const legacy = { billing: { consumer_key: "private-value" } };
		expect(refusalOf({ providers: { shop }, ...legacy }).context).toEqual({
			path: "billing.consumer_key",
			reason: "secret_name",
			env: "SHOP_CONSUMER_KEY",
		});
		expect(
			refusalOf({ providers: { shop, mobile: daraja() }, ...legacy }).context,
		).toEqual({
			path: "billing.consumer_key",
			reason: "secret_name",
			env: null,
		});
	});

	test.each([
		[
			{ facilitatorUrl: "https://f.example.com/k_92" },
			"facilitatorUrl",
			"SENLY_X402_FACILITATOR_URL",
		],
		[
			{ x402: { facilitatorUrl: "https://f.example.com/k_92" } },
			"x402.facilitatorUrl",
			"SENLY_X402_FACILITATOR_URL",
		],
		[
			{ x402: { protect: { facilitator_token: "tok_k_92" } } },
			"x402.protect.facilitator_token",
			"SENLY_X402_FACILITATOR_TOKEN",
		],
	])(
		"a facilitator URL or token passed to createSenly fails startup with SECRET_IN_OPTIONS at %#",
		(options, path, env) => {
			const error = refusalOf(options);

			expect(error.errorCode).toBe("SECRET_IN_OPTIONS");
			expect(error.context).toEqual({ path, reason: "secret_name", env });
			expect(error.message).toContain(env);
			expect(error.message).not.toContain("k_92");
			expect(JSON.stringify(error.context)).not.toContain("k_92");
		},
	);

	test("merchant-built objects and class instances are not inspected", () => {
		class Tracer {
			apiKey = "k";
			startSpan() {
				return undefined;
			}
		}

		expect(() =>
			start({
				database: { password: "pw", url: "postgres://u:pw@db" },
				redis: { url: "redis://:pw@cache" },
				queueConnection: { url: "redis://:pw@cache" },
				email: { apiKey: "re_1" },
				storage: { secretAccessKey: "s" },
				plugins: [{ id: "p", options: { token: "t" } }],
				tracing: { tracer: new Tracer() },
			}),
		).not.toThrow();
	});

	test("the secret option is refused with SECRET_IN_OPTIONS naming SENLY_SECRET without printing its value", () => {
		vi.stubEnv("SENLY_SECRET", "");
		const error = refusalOf({ secret: "x" });

		expect(error.errorCode).toBe("SECRET_IN_OPTIONS");
		expect(error.statusCode).toBe(500);
		expect(error.details).toEqual({
			path: "secret",
			reason: "secret_name",
			env: "SENLY_SECRET",
		});
		expect(error.context).toEqual({
			path: "secret",
			reason: "secret_name",
			env: "SENLY_SECRET",
		});
		expect(error.message).toBe(
			"The createSenly option secret holds a secret. Set SENLY_SECRET in the environment and remove secret from createSenly, then restart the server.",
		);
		expect(error.message).not.toContain('"x"');
		expect(error.message).not.toMatch(/\bx\b/);
		expect(JSON.stringify(error.context)).not.toContain("x");
		expect(JSON.stringify(error.details)).not.toContain("x");
	});

	test.each([
		["empty string", ""],
		["undefined", undefined],
	])(
		"a secret option set to %s is also refused with SECRET_IN_OPTIONS",
		(_label, value) => {
			const error = refusalOf({ secret: value });

			expect(error.errorCode).toBe("SECRET_IN_OPTIONS");
			expect(error.details).toEqual({
				path: "secret",
				reason: "secret_name",
				env: "SENLY_SECRET",
			});
			expect(error.context).toEqual(error.details);
		},
	);

	test("createPaymentContext directly refuses options containing secret without printing its value", async () => {
		const passedSecret = "whsec_direct_context_secret_never_print";
		let caught: unknown;
		try {
			await createPaymentContext(
				partialFake<DBAdapter<SenlyOptions>>({
					id: "stub",
					findMany: async () => [],
				}),
				Object.assign(
					partialFake<SenlyOptions>({
						version: "2026-11-26",
						database: partialFake<SenlyOptions["database"]>({}),
						redis: partialFake<SenlyOptions["redis"]>({}),
						baseURL: "http://localhost:3000",
					}),
					{ secret: passedSecret },
				),
			);
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeInstanceOf(SecretInOptionsError);
		if (!(caught instanceof SecretInOptionsError)) {
			throw new Error("Expected SecretInOptionsError");
		}
		expect(caught.errorCode).toBe("SECRET_IN_OPTIONS");
		expect(caught.details.env).toBe("SENLY_SECRET");
		expect(caught.context).toEqual(caught.details);
		expect(caught.message).not.toContain(passedSecret);
	});

	test("the secret option never leaks an arbitrary secret string in message or context", () => {
		const passedSecret = "whsec_secret_value_should_never_appear_918273";
		const error = refusalOf({ secret: passedSecret });

		expect(error.errorCode).toBe("SECRET_IN_OPTIONS");
		expect(error.details).toEqual({
			path: "secret",
			reason: "secret_name",
			env: "SENLY_SECRET",
		});
		expect(error.context).toEqual(error.details);
		expect(error.message).toContain("SENLY_SECRET");
		expect(error.message).not.toContain(passedSecret);
		expect(JSON.stringify(error.context)).not.toContain(passedSecret);
		expect(JSON.stringify(error.details)).not.toContain(passedSecret);
	});

	test("accepts tax.vatBasis 'accrual' and 'cash' at startup", () => {
		expect(() => start({ tax: { vatBasis: "accrual" } })).not.toThrow();
		expect(() => start({ tax: { vatBasis: "cash" } })).not.toThrow();
	});
});
