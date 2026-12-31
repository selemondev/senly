import {
	InvalidInstanceSecretError,
	SenlyEnvEncryptedError,
} from "@senly/errors";
import { daraja } from "@senly/provider/daraja";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { initSenly } from "@/core/init/base";
import type { PaymentContext } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import type { ApiVersion } from "@/core/utils/version";
import { type Fake, partialFake } from "@/test-support/partial-fake";

const VALID_SECRET =
	"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a";

const settle = async () => {
	for (let turn = 0; turn < 10; turn += 1) {
		const { promise, resolve } = Promise.withResolvers<void>();
		setImmediate(resolve);
		await promise;
	}
};

const createSenlyWith = (
	options: Fake<SenlyOptions>,
	providers?: SenlyOptions["providers"],
) => {
	const initFn = vi.fn(
		() => new Promise<PaymentContext<SenlyOptions>>(() => {}),
	);
	const start = () =>
		initSenly(
			{
				...partialFake<SenlyOptions>({ version: "2026-11-26", ...options }),
				providers,
			},
			initFn,
		);
	return { initFn, start };
};

describe("createSenly refused at startup", () => {
	beforeEach(() => {
		vi.stubEnv("NODE_ENV", "development");
		vi.stubEnv("SENLY_STUDIO", "");
		vi.stubEnv("SENLY_SECRET", "");
		vi.stubEnv("DARAJA_CONSUMER_KEY", "key");
		vi.stubEnv("DARAJA_CONSUMER_SECRET", "secret");
		vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "174379");
		vi.stubEnv("DARAJA_PASS_KEY", "pass");
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	test("a createSenly call refused for a too-short secret never starts the runtime", async () => {
		vi.stubEnv("SENLY_SECRET", "whsec_test");
		const { initFn, start } = createSenlyWith({
			database: {},
			redis: {},
			baseURL: "http://localhost:3000",
		});

		expect(start).toThrow(InvalidInstanceSecretError);
		await settle();

		expect(initFn).not.toHaveBeenCalled();
	});

	test("a createSenly call refused for a missing database never starts the runtime", async () => {
		vi.stubEnv("SENLY_SECRET", VALID_SECRET);
		const { initFn, start } = createSenlyWith({
			redis: {},
			baseURL: "http://localhost:3000",
		});

		expect(start).toThrow("Database is required");
		await settle();

		expect(initFn).not.toHaveBeenCalled();
	});

	test("a createSenly call refused for a missing redis never starts the runtime", async () => {
		vi.stubEnv("SENLY_SECRET", VALID_SECRET);
		const { initFn, start } = createSenlyWith({
			database: {},
			baseURL: "http://localhost:3000",
		});

		expect(start).toThrow("Redis is required");
		await settle();

		expect(initFn).not.toHaveBeenCalled();
	});

	test("a createSenly call refused for an unknown schema version never starts the runtime", async () => {
		vi.stubEnv("SENLY_SECRET", VALID_SECRET);
		// SAFETY: tests runtime rejection of an unknown schema version string.
		const unknownVersion = "2099-01-01" as ApiVersion;
		const { initFn, start } = createSenlyWith({
			database: {},
			redis: {},
			baseURL: "http://localhost:3000",
			version: unknownVersion,
		});

		expect(start).toThrow();
		await settle();

		expect(initFn).not.toHaveBeenCalled();
	});

	test.each([
		["SENLY_SECRET", false],
		["DARAJA_CONSUMER_SECRET", true],
	])(
		"a createSenly call with an encrypted %s never starts the runtime",
		async (variable, setInstanceSecret) => {
			if (setInstanceSecret) {
				vi.stubEnv("SENLY_SECRET", VALID_SECRET);
			}
			const ciphertext = "encrypted:BFk2xQd9TQ1u3c2b7Qm0oZy8fGx4wHnR";
			vi.stubEnv(variable, ciphertext);
			const { initFn, start } = createSenlyWith(
				{
					database: {},
					redis: {},
					baseURL: "http://localhost:3000",
				},
				{ mobile: daraja() },
			);

			let refusal: unknown;
			try {
				start();
			} catch (error) {
				refusal = error;
			}
			await settle();

			expect(refusal).toBeInstanceOf(SenlyEnvEncryptedError);
			expect(refusal).toMatchObject({ variable, reason: "encrypted" });
			expect(String(refusal)).not.toContain(ciphertext);
			expect(initFn).not.toHaveBeenCalled();
		},
	);

	test("an unregistered provider's secret is never read", async () => {
		vi.stubEnv("SENLY_SECRET", VALID_SECRET);
		vi.stubEnv("DARAJA_CONSUMER_SECRET", "encrypted:unused");
		const { initFn, start } = createSenlyWith({
			database: {},
			redis: {},
			baseURL: "http://localhost:3000",
		});
		expect(start).not.toThrow();
		await settle();
		expect(initFn).toHaveBeenCalledTimes(1);
	});
	describe("in production", () => {
		beforeEach(() => {
			vi.stubEnv("NODE_ENV", "production");
			vi.stubEnv("SENLY_SECRET", VALID_SECRET);
			vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "600998");
			vi.stubEnv("DARAJA_PASS_KEY", "live-pass-key");
		});

		const productionOptions = (
			extra: Fake<SenlyOptions> = {},
		): Fake<SenlyOptions> => ({
			database: {},
			redis: {},
			baseURL: "https://acme.test",
			trustedOrigins: ["https://acme.test"],
			...extra,
		});

		test("a createSenly call with no client IP source never starts the runtime", async () => {
			const { initFn, start } = createSenlyWith(productionOptions());

			expect(start).toThrow("No client IP source is configured");
			await settle();

			expect(initFn).not.toHaveBeenCalled();
		});

		test.each([
			["trustedIpHeaders", { trustedIpHeaders: ["x-real-ip"] }],
			["trustSocketAddress", { trustSocketAddress: true }],
			["rate limiting turned off", { rateLimit: { enabled: false } }],
		])("a createSenly call with %s starts", async (_name, extra) => {
			const { initFn, start } = createSenlyWith(productionOptions(extra));

			expect(start).not.toThrow();
			await settle();

			expect(initFn).toHaveBeenCalledTimes(1);
		});
	});
});
