import { describe, expect, it } from "bun:test";

import {
	auditEnvironment,
	CredentialProxy,
	OperationIndex,
	parseVarlockEnvSchema,
	PathRejectedError,
	PolicyGate,
	REDACTED_PLACEHOLDER,
	renderVarlockEnvSchema,
	scanContentForSecretLeaks,
	SecretRedactor,
	SENLY_ENV_SPECIFICATIONS,
} from "../src/index";

describe("SecretRedactor", () => {
	it("redacts literal secrets, base64/url variants, tokens, connection strings, and sensitive fields", () => {
		const rawSecret = "super_secret_senly_signing_key_991122";
		const redactor = new SecretRedactor({ sensitiveValues: [rawSecret] });
		const encodedSecret = Buffer.from(rawSecret, "utf8").toString("base64");

		const scrubbedText = redactor.redactText(
			`raw=${rawSecret} b64=${encodedSecret} pg=postgresql://admin:hunter2@db.internal:5432/senly hdr=Bearer tok_1234567890abcdef wh=whsec_1234567890abcdef1234`,
		);
		expect(scrubbedText).not.toContain(rawSecret);
		expect(scrubbedText).not.toContain(encodedSecret);
		expect(scrubbedText).not.toContain("hunter2");
		expect(scrubbedText).not.toContain("tok_1234567890abcdef");
		expect(scrubbedText).not.toContain("whsec_1234567890abcdef1234");
		expect(scrubbedText).toContain(REDACTED_PLACEHOLDER);

		const scrubbedRecord = redactor.redactValue({
			id: "wh_01",
			url: "https://hooks.acme.test/senly",
			signing_secret: "whsec_live_very_secret_value",
			previous_signing_secret: "whsec_old_very_secret_value",
			nested: { api_key: "sk_live_0000000000000000" },
		});
		expect(scrubbedRecord.url).toBe("https://hooks.acme.test/senly");
		expect(scrubbedRecord.signing_secret).toBe(REDACTED_PLACEHOLDER);
		expect(scrubbedRecord.previous_signing_secret).toBe(REDACTED_PLACEHOLDER);
		expect(scrubbedRecord.nested.api_key).toBe(REDACTED_PLACEHOLDER);
	});
});

describe("Varlock env-schema & leak scanner", () => {
	it("audits core, database, Daraja, stablecoin, and x402 environment variables without exposing sensitive values", () => {
		const secretValue = "senly_prod_secret_0123456789abcdef";
		const darajaKey = "daraja_consumer_key_0123456789abcd";
		const baseRpc = "https://base-mainnet.rpc.internal/secret_token";
		const report = auditEnvironment({
			SENLY_SECRET: secretValue,
			SENLY_URL: "https://billing.acme.test",
			DATABASE_URL: "mysql://senly:topsecret@localhost:3306/senly",
			SENLY_MCP_MODE: "read-only",
			DARAJA_ENVIRONMENT: "sandbox",
			DARAJA_CONSUMER_KEY: darajaKey,
			SENLY_BASE_ADDRESS: "0x1111111111111111111111111111111111111111",
			SENLY_BASE_RPC_URLS: baseRpc,
			SENLY_X402_FACILITATOR_URL: "https://facilitator.acme.test",
		});

		expect(report.healthy).toBe(true);
		const serialized = JSON.stringify(report);
		expect(serialized).not.toContain(secretValue);
		expect(serialized).not.toContain("topsecret");
		expect(serialized).not.toContain(darajaKey);
		expect(serialized).not.toContain(baseRpc);
		expect(serialized).not.toContain("https://facilitator.acme.test");

		const senlyUrlEntry = report.entries.find(
			(entry) => entry.name === "SENLY_URL",
		);
		expect(senlyUrlEntry?.publicPreview).toBe("https://billing.acme.test");

		const baseAddressEntry = report.entries.find(
			(entry) => entry.name === "SENLY_BASE_ADDRESS",
		);
		expect(baseAddressEntry?.publicPreview).toBe(
			"0x1111111111111111111111111111111111111111",
		);

		const secretEntry = report.entries.find(
			(entry) => entry.name === "SENLY_SECRET",
		);
		expect(secretEntry?.status).toBe("configured");
		expect(secretEntry?.publicPreview).toBeUndefined();

		const specNames = SENLY_ENV_SPECIFICATIONS.map((spec) => spec.name);
		expect(specNames).not.toContain("SENLY_BASE_URL");
		expect(specNames).not.toContain("MPESA_CONSUMER_KEY");
		expect(specNames).not.toContain("STRIPE_SECRET_KEY");
		expect(specNames).toContain("SENLY_URL");
		expect(specNames).toContain("DARAJA_CONSUMER_KEY");
		expect(specNames).toContain("SENLY_SOLANA_ADDRESS");
		expect(specNames).toContain("SENLY_TRON_API_KEY");
	});

	it("round-trips Varlock @env-spec schemas and detects hardcoded leaks with redacted previews", () => {
		const renderedSchema = renderVarlockEnvSchema(["core", "database", "mcp"]);
		expect(renderedSchema).toContain("@sensitive");
		expect(renderedSchema).toContain("@required");

		const parsedSpecs = parseVarlockEnvSchema(renderedSchema);
		expect(
			parsedSpecs.some(
				(spec) =>
					spec.name === "SENLY_SECRET" && spec.sensitive && spec.required,
			),
		).toBe(true);

		const leakFindings = scanContentForSecretLeaks(
			"src/config.ts",
			`const key = "whsec_abcdef1234567890abcd";\nconst db = "postgresql://user:my_real_pw@host:5432/app";`,
		);
		expect(leakFindings).toHaveLength(2);
		expect(JSON.stringify(leakFindings)).not.toContain(
			"whsec_abcdef1234567890abcd",
		);
		expect(JSON.stringify(leakFindings)).not.toContain("my_real_pw");
	});
});

describe("PolicyGate & CredentialProxy", () => {
	it("blocks mutations in read-only mode, enforces per-currency caps, and refuses missing currencies", () => {
		const readOnlyGate = new PolicyGate({ mode: "read-only" });
		expect(
			readOnlyGate.evaluate({
				httpMethod: "GET",
				path: "/customers",
				dryRun: false,
			}).allowedToExecute,
		).toBe(true);
		expect(
			readOnlyGate.evaluate({
				httpMethod: "POST",
				path: "/refunds",
				dryRun: false,
			}).status,
		).toBe("blocked_read_only");

		const operateGate = new PolicyGate({
			mode: "operate",
			currencyCapsMinorUnits: { USD: 50_000, KES: 500_000 },
		});
		expect(
			operateGate.evaluate({
				httpMethod: "POST",
				path: "/refunds",
				dryRun: false,
				money: {
					kind: "known",
					impacts: [{ amountMinorUnits: 25_000, currency: "USD" }],
				},
			}).allowedToExecute,
		).toBe(true);
		expect(
			operateGate.evaluate({
				httpMethod: "POST",
				path: "/refunds",
				dryRun: false,
				money: {
					kind: "known",
					impacts: [{ amountMinorUnits: 75_000, currency: "USD" }],
				},
			}).status,
		).toBe("approval_required");
		// Missing currency must never be converted or silently allowed
		expect(
			operateGate.evaluate({
				httpMethod: "POST",
				path: "/refunds",
				dryRun: false,
				money: {
					kind: "known",
					impacts: [{ amountMinorUnits: 100, currency: "EUR" }],
				},
			}).status,
		).toBe("approval_required");
		// A money-moving request whose amount cannot be worked out needs a human.
		expect(
			operateGate.evaluate({
				httpMethod: "POST",
				path: "/refunds",
				dryRun: false,
				money: { kind: "unknown", reason: "no payment intent" },
			}).status,
		).toBe("approval_required");
		// Caps are never summed across currencies.
		expect(
			operateGate.evaluate({
				httpMethod: "POST",
				path: "/payouts",
				dryRun: false,
				money: {
					kind: "known",
					impacts: [
						{ amountMinorUnits: 40_000, currency: "USD" },
						{ amountMinorUnits: 400_000, currency: "KES" },
					],
				},
			}).status,
		).toBe("allowed");
	});

	it("keeps every request inside the base path", async () => {
		const seen: string[] = [];
		const proxy = new CredentialProxy({
			baseUrl: "https://shop.acme.test/api/billing",
			bearerToken: "senly_agent_token_path_test_1234",
			redactor: new SecretRedactor(),
			fetchImplementation: async (url) => {
				seen.push(String(url));
				return Response.json({});
			},
		});
		for (const path of [
			"../../admin/users",
			"%2e%2e/admin",
			"/a//b",
			"customers?limit=1",
			"a\\b",
		]) {
			await expect(proxy.execute({ method: "GET", path })).rejects.toThrow(
				PathRejectedError,
			);
		}
		await proxy.execute({ method: "GET", path: "customers/cus_1" });
		expect(seen).toEqual([
			"https://shop.acme.test/api/billing/customers/cus_1",
		]);
	});

	it("never shows values for variables a custom schema marks public", () => {
		const report = auditEnvironment(
			{
				GITHUB_TOKEN: "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
				SENLY_URL: "https://b.acme.test",
			},
			parseVarlockEnvSchema("GITHUB_TOKEN=\nSENLY_URL=\n"),
		);
		expect(JSON.stringify(report)).not.toContain("ghp_");
		expect(JSON.stringify(report)).toContain("https://b.acme.test");
	});

	it("injects bearer auth + idempotency key, rejects caller auth headers, and redacts response leaks", async () => {
		const token = "senly_agent_token_super_secret_987654";
		const redactor = new SecretRedactor();
		const capturedAuthHeaders: (string | null)[] = [];
		const capturedIdempotencyKeys: (string | null)[] = [];

		const proxy = new CredentialProxy({
			baseUrl: "https://billing.acme.test/api",
			bearerToken: token,
			redactor,
			fetchImplementation: async (
				_url: RequestInfo | URL,
				init?: RequestInit,
			) => {
				const headers = new Headers(init?.headers);
				capturedAuthHeaders.push(headers.get("authorization"));
				capturedIdempotencyKeys.push(headers.get("idempotency-key"));
				return new Response(
					JSON.stringify({
						id: "ref_123",
						signing_secret: "whsec_should_never_leak_123456",
						echoedToken: token,
					}),
					{
						status: 201,
						headers: {
							"content-type": "application/json",
							"set-cookie": "session=secret_cookie",
						},
					},
				);
			},
		});

		await expect(
			proxy.execute({
				method: "GET",
				path: "/customers",
				headers: { Authorization: "Bearer spoofed" },
			}),
		).rejects.toThrow("Caller-supplied credential header");

		const response = await proxy.execute({
			method: "POST",
			path: "/refunds",
			body: { amount: 5000, currency: "USD" },
		});

		expect(capturedAuthHeaders.at(-1)).toBe(`Bearer ${token}`);
		expect(capturedIdempotencyKeys.at(-1)).toMatch(/^mcp_[a-f0-9]{32}$/);
		expect(response.headers["set-cookie"]).toBeUndefined();
		const serialized = JSON.stringify(response.body);
		expect(serialized).not.toContain(token);
		expect(serialized).not.toContain("whsec_should_never_leak_123456");
	});

	it("indexes and searches OpenAPI operations cleanly", () => {
		const index = new OperationIndex({
			paths: {
				"/customers": {
					get: {
						operationId: "listCustomers",
						summary: "List customers",
						tags: ["Customers"],
					},
					post: {
						operationId: "createCustomer",
						summary: "Create a customer",
						tags: ["Customers"],
					},
				},
				"/refunds": {
					post: {
						operationId: "createRefund",
						summary: "Issue a refund",
						tags: ["Refunds"],
					},
				},
			},
		});

		expect(index.totalCount).toBe(3);
		const matches = index.search("refund");
		expect(matches[0]?.operationId).toBe("createRefund");
		expect(index.getById("createCustomer")?.method).toBe("POST");
	});
});
