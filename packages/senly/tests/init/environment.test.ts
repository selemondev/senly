import { describe, expect, it } from "vitest";

import {
	formatEnvironmentIssues,
	validateEnvironment,
} from "@/core/init/environment";

const validEnvironment = (): Record<string, string | undefined> => ({
	DARAJA_CONSUMER_KEY: "ck_live",
	DARAJA_CONSUMER_SECRET: "cs_live",
	DARAJA_BUSINESS_SHORT_CODE: "600000",
	DARAJA_PASS_KEY: "pk_live",
});

const variablesOf = (source: Record<string, string | undefined>) =>
	validateEnvironment(source).issues.map((issue) => issue.variable);

describe("validateEnvironment (F7)", () => {
	it("passes when all required Daraja credentials are present", () => {
		const result = validateEnvironment(validEnvironment());
		expect(result.ok).toBe(true);
		expect(result.issues).toEqual([]);
	});

	it("ignores unrelated environment variables", () => {
		const result = validateEnvironment({
			...validEnvironment(),
			DATABASE_URL: "postgres://…",
			REDIS_URL: "redis://…",
			PATH: "/usr/bin",
		});
		expect(result.ok).toBe(true);
	});

	it("flags a single missing required credential with a clear message", () => {
		const source = validEnvironment();
		source.DARAJA_PASS_KEY = undefined;
		const result = validateEnvironment(source);
		expect(result.ok).toBe(false);
		expect(result.issues).toContainEqual({
			variable: "DARAJA_PASS_KEY",
			message: "is required but not set",
		});
	});

	it("aggregates ALL missing required credentials, not just the first", () => {
		const missing = variablesOf({});
		expect(missing).toContain("DARAJA_CONSUMER_KEY");
		expect(missing).toContain("DARAJA_CONSUMER_SECRET");
		expect(missing).toContain("DARAJA_BUSINESS_SHORT_CODE");
		expect(missing).toContain("DARAJA_PASS_KEY");
		expect(missing.length).toBe(4);
	});

	it("rejects an empty (whitespace-only) required credential", () => {
		const source = validEnvironment();
		source.DARAJA_CONSUMER_KEY = "   ";
		const result = validateEnvironment(source);
		expect(result.ok).toBe(false);
		expect(result.issues).toContainEqual({
			variable: "DARAJA_CONSUMER_KEY",
			message: "must be set and non-empty",
		});
	});

	it("treats reversal/integration credentials as optional when absent", () => {
		const result = validateEnvironment(validEnvironment());
		expect(result.ok).toBe(true);
	});

	it("still rejects an optional credential that is present but empty", () => {
		const result = validateEnvironment({
			...validEnvironment(),
			DARAJA_SECURITY_CREDENTIAL: "",
		});
		expect(result.ok).toBe(false);
		expect(
			variablesOf({
				...validEnvironment(),
				DARAJA_SECURITY_CREDENTIAL: "",
			}),
		).toContain("DARAJA_SECURITY_CREDENTIAL");
	});

	it("catches the real MPESA_-vs-DARAJA_ misconfiguration", () => {
		const result = validateEnvironment({
			MPESA_CONSUMER_KEY: "ck",
			MPESA_CONSUMER_SECRET: "cs",
			SENLY_URL: "https://api.example.com",
		});
		expect(result.ok).toBe(false);
		expect(
			variablesOf({ MPESA_CONSUMER_KEY: "ck", MPESA_CONSUMER_SECRET: "cs" }),
		).toEqual([
			"DARAJA_CONSUMER_KEY",
			"DARAJA_CONSUMER_SECRET",
			"DARAJA_BUSINESS_SHORT_CODE",
			"DARAJA_PASS_KEY",
		]);
	});

	it("renders issues as an indented, readable list", () => {
		const source = validEnvironment();
		source.DARAJA_CONSUMER_KEY = undefined;
		const rendered = formatEnvironmentIssues(
			validateEnvironment(source).issues,
		);
		expect(rendered).toBe("  - DARAJA_CONSUMER_KEY: is required but not set");
	});

	describe("money-out credential pairing (#9)", () => {
		it("passes when both initiator and security credential are absent (collection-only)", () => {
			expect(validateEnvironment(validEnvironment()).ok).toBe(true);
		});

		it("passes when both are present", () => {
			const result = validateEnvironment({
				...validEnvironment(),
				DARAJA_INITIATOR_NAME: "apiop",
				DARAJA_SECURITY_CREDENTIAL: "cred==",
			});
			expect(result.ok).toBe(true);
		});

		it("flags the missing half when only the initiator is set", () => {
			const result = validateEnvironment({
				...validEnvironment(),
				DARAJA_INITIATOR_NAME: "apiop",
			});
			expect(result.ok).toBe(false);
			expect(result.issues.map((i) => i.variable)).toContain(
				"DARAJA_SECURITY_CREDENTIAL",
			);
		});

		it("flags the missing half when only the credential is set", () => {
			const result = validateEnvironment({
				...validEnvironment(),
				DARAJA_SECURITY_CREDENTIAL: "cred==",
			});
			expect(result.ok).toBe(false);
			expect(result.issues.map((i) => i.variable)).toContain(
				"DARAJA_INITIATOR_NAME",
			);
		});

		it("accepts the initiator password as the credential half", () => {
			const result = validateEnvironment({
				...validEnvironment(),
				DARAJA_INITIATOR_NAME: "apiop",
				DARAJA_INITIATOR_PASSWORD: "plaintext-pass",
			});
			expect(result.ok).toBe(true);
		});

		it("flags the missing initiator name when only the password is set", () => {
			const result = validateEnvironment({
				...validEnvironment(),
				DARAJA_INITIATOR_PASSWORD: "plaintext-pass",
			});
			expect(result.ok).toBe(false);
			expect(result.issues.map((i) => i.variable)).toContain(
				"DARAJA_INITIATOR_NAME",
			);
		});
	});

	describe("production SENLY_URL callback base (#10)", () => {
		it("requires SENLY_URL in production", () => {
			const result = validateEnvironment(validEnvironment(), {
				production: true,
			});
			expect(result.ok).toBe(false);
			expect(result.issues).toContainEqual({
				variable: "SENLY_URL",
				message:
					'is required in production (it is the Daraja callback base URL; NODE_ENV is "unset")',
			});
		});

		it("names the NODE_ENV value in the production SENLY_URL error", () => {
			const result = validateEnvironment(
				{ ...validEnvironment(), NODE_ENV: "staging" },
				{ production: true },
			);
			expect(result.issues[0]?.message).toContain('NODE_ENV is "staging"');
		});

		it("requires https:// for SENLY_URL in production", () => {
			const result = validateEnvironment(
				{ ...validEnvironment(), SENLY_URL: "http://api.acme.co" },
				{ production: true },
			);
			expect(result.ok).toBe(false);
			expect(result.issues.map((i) => i.variable)).toContain("SENLY_URL");
		});

		it("passes with an https:// SENLY_URL in production", () => {
			const result = validateEnvironment(
				{ ...validEnvironment(), SENLY_URL: "https://api.acme.co" },
				{ production: true },
			);
			expect(result.ok).toBe(true);
		});

		it("does not require SENLY_URL outside production", () => {
			expect(validateEnvironment(validEnvironment()).ok).toBe(true);
			expect(
				validateEnvironment(validEnvironment(), { production: false }).ok,
			).toBe(true);
		});

		it("rejects an http:// baseURL option even when SENLY_URL is https://", () => {
			const result = validateEnvironment(
				{ ...validEnvironment(), SENLY_URL: "https://api.acme.co" },
				{ production: true, baseURL: "http://api.acme.co" },
			);
			expect(result.ok).toBe(false);
			expect(result.issues.map((i) => i.variable)).toEqual(["baseURL"]);
		});

		it("accepts an https:// baseURL option without SENLY_URL", () => {
			const result = validateEnvironment(validEnvironment(), {
				production: true,
				baseURL: "https://api.acme.co",
			});
			expect(result.ok).toBe(true);
		});
	});
});
