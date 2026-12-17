import { describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";

import {
	AuditLog,
	createSenlyMcpServer,
	REDACTED_PLACEHOLDER,
	SecretRedactor,
} from "../src/index";

describe("AuditLog", () => {
	it("hash-chains entries, redacts secrets, persists JSONL, and verifies integrity", () => {
		const tempDir = mkdtempSync(join(tmpdir(), "senly-mcp-audit-"));
		const logPath = join(tempDir, "audit.jsonl");

		try {
			const secretToken = "sk_live_audit_secret_987654";
			const redactor = new SecretRedactor({ sensitiveValues: [secretToken] });
			const auditLog = new AuditLog({ redactor, filePath: logPath });

			const first = auditLog.record({
				toolName: "senly_call_api",
				mode: "operate",
				policyStatus: "allowed",
				outcome: "succeeded",
				httpMethod: "POST",
				path: "/refunds",
				monetaryImpacts: [{ amountMinorUnits: 5000, currency: "USD" }],
				summary: `Created refund with ${secretToken}`,
			});

			const second = auditLog.record({
				toolName: "senly_trigger_event",
				mode: "dev",
				policyStatus: "dry_run_only",
				outcome: "dry_run",
				summary: "Dry run invoice.paid",
			});

			expect(first.summary).not.toContain(secretToken);
			expect(first.summary).toContain(REDACTED_PLACEHOLDER);
			expect(second.previousHash).toBe(first.entryHash);
			expect(auditLog.verifyIntegrity()).toEqual({
				intact: true,
				verifiedCount: 2,
			});

			const lines = readFileSync(logPath, "utf8").trim().split("\n");
			expect(lines).toHaveLength(2);
			expect(lines[0]).not.toContain(secretToken);

			// A restart continues the stored chain instead of starting a new one.
			const restarted = new AuditLog({ redactor, filePath: logPath });
			const third = restarted.record({
				toolName: "senly_webhooks",
				mode: "dev",
				policyStatus: "allowed",
				outcome: "succeeded",
				summary: "Replayed delivery",
			});
			expect(third.sequence).toBe(3);
			expect(third.previousHash).toBe(second.entryHash);
			expect(restarted.verifyFile()).toEqual({
				intact: true,
				verifiedCount: 3,
			});
		} finally {
			rmSync(tempDir, { recursive: true, force: true });
		}
	});
});

describe("MCP Elicitation approvals, audit log, trigger_event, and schema_diff", () => {
	it("prompts the human via official MCP elicitInput when a monetary cap is exceeded and executes only when approved", async () => {
		let executedRefundCalls = 0;
		let approveNextRequest = true;
		const elicitationMessages: string[] = [];
		const triggeredCommands: string[] = [];

		const { server, auditLog } = createSenlyMcpServer({
			mode: "operate",
			baseUrl: "https://billing.acme.test",
			bearerToken: "senly_agent_token_elicitation_test",
			currencyCapsMinorUnits: { USD: 5_000 },
			schemaDiffProvider: async () => ({
				hasChanges: true,
				hasDestructiveChanges: true,
				operations: [
					{
						kind: "additive",
						table: "subscriptions",
						statement:
							"ALTER TABLE subscriptions ADD COLUMN trial_source TEXT;",
						description: "Add trial_source column",
					},
					{
						kind: "destructive",
						table: "customers",
						statement: "ALTER TABLE customers DROP COLUMN legacy_code;",
						description: "Drop legacy_code column",
					},
				],
			}),
			cliRunner: async (args) => {
				triggeredCommands.push(args.join(" "));
				return {
					exitCode: 0,
					stdout: JSON.stringify({
						event: { type: args[1], id: "evt_01" },
						outcome: "accepted",
					}),
					stderr: "",
				};
			},
			fetchImplementation: async (input, init) => {
				const url = new URL(String(input));
				if (url.pathname === "/refunds" && init?.method === "POST") {
					executedRefundCalls += 1;
					return Response.json({ id: "ref_approved_01", status: "SUCCEEDED" });
				}
				if (url.pathname.startsWith("/payment_intents/")) {
					return Response.json({
						id: url.pathname.split("/")[2],
						amount: 90_000,
						currency: "USD",
					});
				}
				return Response.json({ ok: true });
			},
		});

		const [clientTransport, serverTransport] =
			InMemoryTransport.createLinkedPair();
		const client = new Client(
			{ name: "elicitation-client", version: "0.1.0" },
			{ capabilities: { elicitation: {} } },
		);

		client.setRequestHandler(ElicitRequestSchema, async (request) => {
			expect(request.params.message).toContain("USD");
			elicitationMessages.push(request.params.message);
			if (approveNextRequest) {
				return {
					action: "accept",
					content: {
						approved: true,
						note: "Approved by finance lead",
					},
				};
			}
			return {
				action: "decline",
			};
		});

		await Promise.all([
			server.connect(serverTransport),
			client.connect(clientTransport),
		]);

		try {
			// 1. Over-cap refund -> human approves -> executes cleanly
			approveNextRequest = true;
			const approvedResult = await client.callTool({
				name: "senly_call_api",
				arguments: {
					method: "POST",
					path: "/refunds",
					body: { payment_intent_id: "pi_1", amount: 25_000 },
					monetaryImpact: { amountMinorUnits: 25_000, currency: "USD" },
				},
			});
			expect(approvedResult.isError).toBe(false);
			expect(executedRefundCalls).toBe(1);
			expect(JSON.stringify(approvedResult)).toContain(
				"Approved by finance lead",
			);
			expect(elicitationMessages[0]).toContain("25000 minor units of USD");

			// 2. Over-cap refund -> human declines -> blocked
			approveNextRequest = false;
			const declinedResult = await client.callTool({
				name: "senly_call_api",
				arguments: {
					method: "POST",
					path: "/refunds",
					body: { payment_intent_id: "pi_2", amount: 30_000 },
				},
			});
			expect(declinedResult.isError).toBe(true);
			expect(executedRefundCalls).toBe(1);

			// 2b. A refund with no declared amount is still capped: the server
			// reads the payment intent and refunds its full amount.
			approveNextRequest = false;
			const undeclaredResult = await client.callTool({
				name: "senly_call_api",
				arguments: {
					method: "POST",
					path: "/refunds",
					body: { payment_intent_id: "pi_3" },
				},
			});
			expect(undeclaredResult.isError).toBe(true);
			expect(executedRefundCalls).toBe(1);
			expect(elicitationMessages.at(-1)).toContain("90000 minor units of USD");

			// 2c. A declared amount that does not match the body is refused outright.
			const mismatchResult = await client.callTool({
				name: "senly_call_api",
				arguments: {
					method: "POST",
					path: "/refunds",
					body: { payment_intent_id: "pi_4", amount: 1_000_000 },
					monetaryImpact: { amountMinorUnits: 100, currency: "USD" },
				},
			});
			expect(mismatchResult.isError).toBe(true);
			expect(JSON.stringify(mismatchResult)).toContain("blocked_mismatch");
			expect(executedRefundCalls).toBe(1);

			// 3. CLI triggers also create billing records.
			const declinedTrigger = await client.callTool({
				name: "senly_trigger_event",
				arguments: { eventType: "invoice.paid", currency: "usd" },
			});
			expect(declinedTrigger.isError).toBe(true);
			expect(triggeredCommands).toEqual([]);
			approveNextRequest = true;
			const triggerResult = await client.callTool({
				name: "senly_trigger_event",
				arguments: { eventType: "invoice.paid", currency: "usd" },
			});
			expect(triggerResult.isError).toBe(false);
			expect(JSON.stringify(triggerResult)).toContain("evt_01");
			expect(triggeredCommands).toEqual([
				"trigger invoice.paid --currency USD",
			]);

			// 4. Schema diff preview flags destructive DROP COLUMN
			const diffResult = await client.callTool({
				name: "senly_schema_diff",
				arguments: {},
			});
			const diffText = JSON.stringify(diffResult);
			expect(diffText).toContain("refusedDestructive");
			expect(diffText).toContain("legacy_code");

			// 5. Audit log contains all entries with intact hash chain
			const auditResult = await client.callTool({
				name: "senly_audit_log",
				arguments: { limit: 10 },
			});
			const auditText = JSON.stringify(auditResult);
			expect(auditText).toContain("approved_by_human");
			expect(auditText).toContain("declined_by_human");
			expect(auditLog.verifyIntegrity().intact).toBe(true);
		} finally {
			await client.close();
			await server.close();
		}
	});
});
