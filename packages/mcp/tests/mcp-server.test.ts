import { describe, expect, it } from "bun:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createSenlyMcpServer } from "../src/index";

const SAMPLE_OPENAPI = {
	openapi: "3.1.0",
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
				summary: "Create a refund",
				tags: ["Refunds"],
			},
		},
	},
};

describe("@senly/mcp protocol integration", () => {
	it("serves tools, resources, and prompts over official MCP transport with zero secret exposure", async () => {
		const secretKey = "senly_super_secret_key_for_mcp_test_001";
		const { server } = createSenlyMcpServer({
			mode: "operate",
			baseUrl: "https://billing.acme.test",
			bearerToken: secretKey,
			currencyCapsMinorUnits: { USD: 10_000 },
			openApiDocument: SAMPLE_OPENAPI,
			environment: {
				SENLY_SECRET: secretKey,
				SENLY_URL: "https://billing.acme.test",
				DATABASE_URL: "postgresql://senly:db_pw_secret@localhost:5432/senly",
			},
			fetchImplementation: async () =>
				new Response(
					JSON.stringify({
						data: [{ id: "cus_01", name: "Sam Ortega" }],
						leaked: secretKey,
						SENLY_BASE_RPC_URLS: "https://rpc.example.test/private-service-key",
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				),
		});

		const [clientTransport, serverTransport] =
			InMemoryTransport.createLinkedPair();
		const client = new Client({ name: "test-client", version: "0.1.0" });

		await Promise.all([
			server.connect(serverTransport),
			client.connect(clientTransport),
		]);

		try {
			const toolList = await client.listTools();
			const toolNames = toolList.tools.map((tool) => tool.name);
			expect(toolNames).toContain("senly_env_check");
			expect(toolNames).toContain("senly_env_scaffold");
			expect(toolNames).toContain("senly_scan_leaks");
			expect(toolNames).toContain("senly_lookup_error");
			expect(toolNames).toContain("senly_search_api");
			expect(toolNames).toContain("senly_describe_api");
			expect(toolNames).toContain("senly_call_api");

			// 1. Env check never returns secrets
			const envResult = await client.callTool({
				name: "senly_env_check",
				arguments: {},
			});
			const envText = JSON.stringify(envResult);
			expect(envText).not.toContain(secretKey);
			expect(envText).not.toContain("db_pw_secret");
			expect(envText).toContain("https://billing.acme.test");

			// 2. Error code lookup returns canonical @senly/errors description
			const errorResult = await client.callTool({
				name: "senly_lookup_error",
				arguments: { query: "OPERATOR_APPROVAL_SECOND_ACTOR_REQUIRED" },
			});
			expect(JSON.stringify(errorResult)).toContain(
				"another operator must approve",
			);

			// 3. Dynamic OpenAPI search
			const searchResult = await client.callTool({
				name: "senly_search_api",
				arguments: { query: "customer" },
			});
			expect(JSON.stringify(searchResult)).toContain("listCustomers");

			// 4. Proxied GET redacts any leaked secret from response
			const callResult = await client.callTool({
				name: "senly_call_api",
				arguments: { method: "GET", path: "/customers" },
			});
			const callText = JSON.stringify(callResult);
			expect(callText).toContain("Sam Ortega");
			expect(callText).not.toContain(secretKey);
			expect(callText).not.toContain("private-service-key");

			// 5. Over-cap refund is blocked by per-currency policy gate
			const blockedRefund = await client.callTool({
				name: "senly_call_api",
				arguments: {
					method: "POST",
					path: "/refunds",
					body: { amount: 50_000, currency: "USD" },
					monetaryImpact: { amountMinorUnits: 50_000, currency: "USD" },
				},
			});
			expect(blockedRefund.isError).toBe(true);
			expect(JSON.stringify(blockedRefund)).toContain("approval_required");

			// 6. Official MCP Resources & Prompts
			const schemaResource = await client.readResource({
				uri: "senly://env/schema",
			});
			expect(JSON.stringify(schemaResource)).toContain("@sensitive");

			const promptList = await client.listPrompts();
			expect(promptList.prompts.map((prompt) => prompt.name)).toContain(
				"audit-env-safety",
			);
		} finally {
			await client.close();
			await server.close();
		}
	});
});
