import { SecretInOptionsError } from "@senly/errors";
import type { LogDrainRecord } from "@senly/logger";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { initSenly } from "@/core/init/base";
import type { SenlyOptions } from "@/core/types/init";

const RUNTIME = Symbol.for("senly.runtime");
const VALID_SECRET = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;

const neverInit = () => new Promise<never>(() => {});

const start = <Extra>(extra: Extra) => {
	// SAFETY: the context never resolves, so nothing reads the stub database or Redis client.
	const base = {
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
	beforeEach(() => {
		// SAFETY: the runtime scope is written only by runtime/instance.ts, always as { warned: Set<string> }.
		(globalThis as Record<symbol, { warned: Set<string> }>)[
			RUNTIME
		]?.warned.clear();
		vi.stubEnv("NODE_ENV", "development");
		vi.stubEnv("SENLY_STUDIO", "");
		vi.stubEnv("SENLY_WEBHOOK_SECRET", VALID_SECRET);
		vi.stubEnv("DARAJA_CONSUMER_KEY", "key");
		vi.stubEnv("DARAJA_CONSUMER_SECRET", "secret");
		vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "174379");
		vi.stubEnv("DARAJA_PASS_KEY", "pass");
	});

	afterEach(() => {
		vi.unstubAllEnvs();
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
			null,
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

	test("the removed daraja option names the Daraja variables", () => {
		expect(refusalOf({ daraja: {} }).context).toEqual({
			path: "daraja",
			reason: "unknown_option",
			env: [
				"DARAJA_TRANSACTION_TYPE",
				"DARAJA_TILL_NUMBER",
				"DARAJA_CALLBACK_SOURCE_IPS",
			],
		});
	});

	test("a consumerKey option names DARAJA_CONSUMER_KEY", () => {
		const error = refusalOf({ consumerKey: "ck" });

		expect(error.context).toEqual({
			path: "consumerKey",
			reason: "secret_name",
			env: "DARAJA_CONSUMER_KEY",
		});
		expect(error.message).toBe(
			"The createSenly option consumerKey holds a secret. Set DARAJA_CONSUMER_KEY in the environment and remove consumerKey from createSenly, then restart the server.",
		);
	});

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

	test("the secret option starts and warns once with SENLY_WEBHOOK_SECRET", async () => {
		vi.stubEnv("SENLY_WEBHOOK_SECRET", "");
		const records: LogDrainRecord[] = [];
		const logger = {
			drain: (batch: LogDrainRecord[]) => {
				records.push(...batch);
			},
		};
		start({ secret: VALID_SECRET, logger });
		const billing = start({ secret: VALID_SECRET, logger });
		await billing.logger.flush();

		const warnings =
			JSON.stringify(records.map((record) => record.event)).split(
				"The secret option in createSenly is deprecated. Set SENLY_WEBHOOK_SECRET",
			).length - 1;
		expect(warnings).toBe(1);
	});

	test("refuses tax.vatBasis 'accrual' at startup with today's message", () => {
		expect(() => start({ tax: { vatBasis: "accrual" } })).toThrow(
			"tax.vatBasis 'accrual' is not supported: accrual VAT requires the finalization model. Use 'cash' (the default).",
		);
	});
});
