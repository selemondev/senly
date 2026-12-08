import { describe, expect, it } from "bun:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import {
	auditLedgerEntries,
	createSenlyMcpHttpHandler,
	createSenlyMcpServer,
	ReadOnlySqlGuard,
	REDACTED_PLACEHOLDER,
	SecretRedactor,
} from "../src/index";

describe("ReadOnlySqlGuard", () => {
	it("permits read-only queries and blocks writes, DDL, and multi-statement smuggling", async () => {
		const secretValue = "sk_live_db_secret_token_999";
		const redactor = new SecretRedactor({ sensitiveValues: [secretValue] });
		const guard = new ReadOnlySqlGuard({ redactor });

		expect(guard.validate("SELECT id, status FROM invoices LIMIT 10;").allowed).toBe(
			true,
		);
		expect(
			guard.validate(
				"WITH recent AS (SELECT id FROM customers) SELECT * FROM recent",
			).allowed,
		).toBe(true);
		expect(guard.validate("DELETE FROM invoices").allowed).toBe(false);
		expect(guard.validate("SELECT 1; DROP TABLE customers;").allowed).toBe(false);
		expect(
			guard.validate("/* comment */ UPDATE customers SET email = 'x'").allowed,
		).toBe(false);
		expect(
			guard.validate("SELECT * FROM invoices INTO OUTFILE '/tmp/pwn'").allowed,
		).toBe(false);

		const result = await guard.execute(
			async () => [
				{
					id: "we_1",
					url: "https://hooks.acme.test/billing",
					signing_secret: "whsec_live_1234567890",
					note: `contains ${secretValue}`,
				},
				{
					id: "we_2",
					url: "https://hooks.acme.test/secondary",
					signing_secret: "whsec_live_0987654321",
					note: "ok",
				},
			],
			"SELECT id, url, signing_secret, note FROM webhook_endpoints",
			1,
		);

		expect(result.rowCount).toBe(1);
		expect(result.truncated).toBe(true);
		const firstRow = result.rows[0];
		expect(firstRow?.signing_secret).toBe(REDACTED_PLACEHOLDER);
		expect(String(firstRow?.note)).not.toContain(secretValue);
		expect(String(firstRow?.note)).toContain(REDACTED_PLACEHOLDER);
	});
});

describe("auditLedgerEntries", () => {
	it("audits double-entry balances strictly per currency in integer minor units", () => {
		const report = auditLedgerEntries([
			{
				journalEntryId: "je_1",
				direction: "debit",
				amountMinorUnits: 5000,
				currency: "USD",
			},
			{
				journalEntryId: "je_1",
				direction: "credit",
				amountMinorUnits: 5000,
				currency: "USD",
			},
			{
				journalEntryId: "je_2",
				direction: "debit",
				amountMinorUnits: 150000,
				currency: "KES",
			},
			{
				journalEntryId: "je_2",
				direction: "credit",
				amountMinorUnits: 140000,
				currency: "KES",
			},
		]);

		expect(report.isBalancedAcrossAllCurrencies).toBe(false);
		expect(report.currencySummaries).toHaveLength(2);

		const kesSummary = report.currencySummaries.find(
			(summary) => summary.currency === "KES",
		);
		const usdSummary = report.currencySummaries.find(
			(summary) => summary.currency === "USD",
		);
		expect(usdSummary?.isBalanced).toBe(true);
		expect(kesSummary?.isBalanced).toBe(false);
		expect(kesSummary?.netImbalanceMinorUnits).toBe(10000);
		expect(report.unbalancedJournals).toHaveLength(1);
		expect(report.unbalancedJournals[0]?.journalId).toBe("je_2");
	});
});

describe("Operational MCP tools", () => {
	it("exposes diagnose, ledger_audit, test_clock, webhooks, jobs, and query_sql over MCP", async () => {
		const agentSecret = "senly_agent_token_operational_test_555";
		const { server } = createSenlyMcpServer({
			mode: "dev",
			baseUrl: "https://billing.acme.test",
			bearerToken: agentSecret,
			sqlExecutor: async () => [
				{
					id: "cus_01",
					name: "Hannah Ito",
					api_key: "sk_live_hidden_value_123456",
				},
			],
			fetchImplementation: async (input, init) => {
				const url = new URL(String(input));
				const method = (init?.method ?? "GET").toUpperCase();

				if (url.pathname === "/customers/cus_01") {
					return Response.json({ id: "cus_01", name: "Hannah Ito" });
				}
				if (url.pathname === "/subscriptions") {
					return Response.json({
						data: [{ id: "sub_01", status: "past_due" }],
					});
				}
				if (url.pathname === "/invoices") {
					return Response.json({
						data: [{ id: "inv_01", status: "open" }],
					});
				}
				if (url.pathname === "/payments") {
					return Response.json({
						data: [{ id: "pay_01", status: "failed" }],
					});
				}
				if (url.pathname === "/test-clocks/clk_01/advance" && method === "POST") {
					return Response.json({ id: "clk_01", status: "advancing" });
				}
				if (url.pathname === "/webhook-endpoints") {
					return Response.json({
						data: [
							{
								id: "we_01",
								url: "https://hooks.acme.test/events",
								signingSecret: "whsec_must_be_redacted_987654",
							},
						],
					});
				}
				if (url.pathname === "/jobs/queues") {
					return Response.json({
						data: [{ name: "webhooks", failed: 2, active: 0 }],
					});
				}
				return Response.json({ ok: true });
			},
		});

		const [clientTransport, serverTransport] =
			InMemoryTransport.createLinkedPair();
		const client = new Client({ name: "ops-test-client", version: "0.1.0" });
		await Promise.all([
			server.connect(serverTransport),
			client.connect(clientTransport),
		]);

		try {
			const diagnoseResult = await client.callTool({
				name: "senly_diagnose",
				arguments: { customerId: "cus_01" },
			});
			const diagnoseText = JSON.stringify(diagnoseResult);
			expect(diagnoseText).toContain("past_due");
			expect(diagnoseText).toContain("anomalyCount");
			expect(diagnoseText).not.toContain(agentSecret);

			const ledgerResult = await client.callTool({
				name: "senly_ledger_audit",
				arguments: {
					entries: [
						{
							journalEntryId: "je_ok",
							direction: "debit",
							amountMinorUnits: 2500,
							currency: "USD",
						},
						{
							journalEntryId: "je_ok",
							direction: "credit",
							amountMinorUnits: 2500,
							currency: "USD",
						},
					],
				},
			});
			const ledgerText = (
				ledgerResult.content as Array<{ type: string; text: string }>
			)[0]?.text;
			const ledgerPayload = JSON.parse(ledgerText ?? "{}") as {
				report?: { isBalancedAcrossAllCurrencies?: boolean };
			};
			expect(ledgerPayload.report?.isBalancedAcrossAllCurrencies).toBe(true);

			const dryRunClock = await client.callTool({
				name: "senly_test_clock",
				arguments: {
					action: "advance",
					clockId: "clk_01",
					frozenTimeIso: "2026-12-31T00:00:00Z",
					dryRun: true,
				},
			});
			expect(JSON.stringify(dryRunClock)).toContain("dry_run_only");

			const webhooksResult = await client.callTool({
				name: "senly_webhooks",
				arguments: { action: "list_endpoints" },
			});
			const webhooksText = JSON.stringify(webhooksResult);
			expect(webhooksText).not.toContain("whsec_must_be_redacted_987654");
			expect(webhooksText).toContain(REDACTED_PLACEHOLDER);

			const jobsResult = await client.callTool({
				name: "senly_jobs",
				arguments: { action: "list_queues" },
			});
			expect(JSON.stringify(jobsResult)).toContain("webhooks");

			const sqlResult = await client.callTool({
				name: "senly_query_sql",
				arguments: { sql: "SELECT id, name, api_key FROM customers" },
			});
			const sqlText = JSON.stringify(sqlResult);
			expect(sqlText).toContain("Hannah Ito");
			expect(sqlText).not.toContain("sk_live_hidden_value_123456");
			expect(sqlText).toContain(REDACTED_PLACEHOLDER);

			const blockedSql = await client.callTool({
				name: "senly_query_sql",
				arguments: { sql: "DROP TABLE customers" },
			});
			expect(blockedSql.isError).toBe(true);

			const searchDocs = await client.callTool({
				name: "senly_search_docs",
				arguments: { query: "subscriptions", limit: 5 },
			});
			expect(JSON.stringify(searchDocs)).toContain("subscriptions");

			const readDoc = await client.callTool({
				name: "senly_read_doc",
				arguments: { slug: "subscriptions" },
			});
			expect(JSON.stringify(readDoc)).toContain("Subscriptions");
		} finally {
			await client.close();
			await server.close();
		}
	});
});

describe("Streamable HTTP MCP handler", () => {
	it("enforces Bearer auth and Origin allow-list and serves JSON-RPC initialize over Web Standard Request/Response", async () => {
		const handler = createSenlyMcpHttpHandler({
			stateless: true,
			enableJsonResponse: true,
			expectedAuthToken: "mcp_http_secret_token_42",
			allowedOrigins: ["https://studio.acme.test"],
		});

		try {
			const initializeBody = JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "initialize",
				params: {
					protocolVersion: "2025-03-26",
					capabilities: {},
					clientInfo: { name: "http-test", version: "0.1.0" },
				},
			});

			// 1. Blocked origin -> 403
			const badOriginResponse = await handler.handleRequest(
				new Request("http://127.0.0.1:3845/mcp", {
					method: "POST",
					headers: {
						"content-type": "application/json",
						accept: "application/json, text/event-stream",
						origin: "https://evil.example",
						authorization: "Bearer mcp_http_secret_token_42",
					},
					body: initializeBody,
				}),
			);
			expect(badOriginResponse.status).toBe(403);

			// 2. Missing/invalid Bearer token -> 401
			const unauthorizedResponse = await handler.handleRequest(
				new Request("http://127.0.0.1:3845/mcp", {
					method: "POST",
					headers: {
						"content-type": "application/json",
						accept: "application/json, text/event-stream",
						origin: "https://studio.acme.test",
						authorization: "Bearer wrong_token",
					},
					body: initializeBody,
				}),
			);
			expect(unauthorizedResponse.status).toBe(401);

			// 3. Valid Bearer token + allowed Origin -> 200 MCP initialize result
			const okResponse = await handler.handleRequest(
				new Request("http://127.0.0.1:3845/mcp", {
					method: "POST",
					headers: {
						"content-type": "application/json",
						accept: "application/json, text/event-stream",
						origin: "https://studio.acme.test",
						authorization: "Bearer mcp_http_secret_token_42",
					},
					body: initializeBody,
				}),
			);
			expect(okResponse.status).toBe(200);
			const jsonPayload = await okResponse.text();
			expect(jsonPayload).toContain("@senly/mcp");
			expect(jsonPayload).toContain("capabilities");
		} finally {
			await handler.close();
		}
	});
});
