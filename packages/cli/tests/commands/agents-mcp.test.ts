import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
	createTemporaryMcpConfig,
	mergeMcpJsonConfig,
	sanitizeAgentEnvironment,
} from "../../src/commands/agents/mcp";
import { agentCommand } from "../../src/commands/agents/run";
import { runMain } from "../support/cli";

const tempDirs: string[] = [];

afterEach(async () => {
	await Promise.all(
		tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
	);
});

describe("CLI @senly/mcp integration", () => {
	it("strips Senly, database, Redis, and payment provider secrets from the agent environment while keeping LLM keys", () => {
		const sanitized = sanitizeAgentEnvironment({
			PATH: "/usr/bin",
			ANTHROPIC_API_KEY: "sk-ant-keep-me",
			OPENAI_API_KEY: "sk-openai-keep-me",
			SENLY_SECRET: "senly_secret_strip_me",
			SENLY_MCP_AGENT_TOKEN: "agent_token_strip_me",
			DATABASE_URL: "postgresql://senly:pw@localhost:5432/senly",
			REDIS_URL: "redis://:pw@localhost:6379",
			STRIPE_SECRET_KEY: "sk_live_strip_me",
			MPESA_CONSUMER_SECRET: "mpesa_strip_me",
			DARAJA_B2C_SECURITY_CREDENTIAL: "daraja_b2c_strip_me",
			DARAJA_CONSUMER_SECRET: "daraja_strip_me",
			PAYSTACK_SECRET_KEY: "paystack_strip_me",
			PAYSTACK_WEBHOOK_SECRET: "paystack_webhook_strip_me",
			RESEND_API_KEY: "re_strip_me",
		});

		expect(sanitized.PATH).toBe("/usr/bin");
		expect(sanitized.ANTHROPIC_API_KEY).toBe("sk-ant-keep-me");
		expect(sanitized.OPENAI_API_KEY).toBe("sk-openai-keep-me");
		expect(sanitized.SENLY_SECRET).toBeUndefined();
		expect(sanitized.SENLY_MCP_AGENT_TOKEN).toBeUndefined();
		expect(sanitized.DATABASE_URL).toBeUndefined();
		expect(sanitized.REDIS_URL).toBeUndefined();
		expect(sanitized.STRIPE_SECRET_KEY).toBeUndefined();
		expect(sanitized.MPESA_CONSUMER_SECRET).toBeUndefined();
		expect(sanitized.RESEND_API_KEY).toBeUndefined();
		expect(sanitized.DARAJA_B2C_SECURITY_CREDENTIAL).toBeUndefined();
		expect(sanitized.DARAJA_CONSUMER_SECRET).toBeUndefined();
		expect(sanitized.PAYSTACK_SECRET_KEY).toBeUndefined();
		expect(sanitized.PAYSTACK_WEBHOOK_SECRET).toBeUndefined();
	});

	it("merges @senly/mcp into existing .mcp.json without overwriting other servers", () => {
		const existing = JSON.stringify({
			mcpServers: {
				postgres: { command: "npx", args: ["-y", "pg-mcp"] },
			},
		});
		// SAFETY: mergeMcpJsonConfig returns serialized JSON containing the merged mcpServers map.
		const merged = JSON.parse(
			mergeMcpJsonConfig(existing, "bun", "http://127.0.0.1:3000/api/senly"),
		) as { mcpServers: Record<string, { command: string; args: string[] }> };

		expect(merged.mcpServers.postgres?.args).toEqual(["-y", "pg-mcp"]);
		expect(merged.mcpServers.senly?.args).toContain("@senly/mcp");
		expect(merged.mcpServers.senly?.args).toContain("--mode");
		expect(merged.mcpServers.senly?.args).toContain("read-only");
		expect(merged.mcpServers.senly?.args).toContain(
			"http://127.0.0.1:3000/api/senly",
		);
	});

	it("creates and cleans up a temporary MCP config and wires --mcp-config for claude", async () => {
		const handle = await createTemporaryMcpConfig("npm", {
			cwd: "/tmp/project",
			baseUrl: "https://billing.acme.test",
			sourceEnv: {
				SENLY_MCP_AGENT_TOKEN: "sealed_token_123",
			},
		});
		// SAFETY: createTemporaryMcpConfig writes a JSON config with mcpServers.senly.env.
		const content = JSON.parse(await readFile(handle.path, "utf8")) as {
			mcpServers: { senly: { env: Record<string, string> } };
		};
		expect(content.mcpServers.senly.env.SENLY_MCP_AGENT_TOKEN).toBe(
			"sealed_token_123",
		);

		const cmd = agentCommand("claude", "PROMPT", handle.path);
		expect(cmd.args).toContain("--mcp-config");
		expect(cmd.args).toContain(handle.path);

		await handle.cleanup();
	});

	it("writes .mcp.json, .cursor/mcp.json, and .zed/settings.json when senly agents add --mcp is passed", async () => {
		const dir = await mkdtemp(join(tmpdir(), "senly-agents-mcp-"));
		tempDirs.push(dir);

		const result = await runMain([
			"agents",
			"add",
			"--cwd",
			dir,
			"--agent",
			"claude,cursor,zed",
			"--mcp",
			"--yes",
		]);
		expect(result.code).toBe(0);

		// SAFETY: senly agents add --mcp writes a JSON config containing mcpServers.
		const rootMcp = JSON.parse(
			await readFile(join(dir, ".mcp.json"), "utf8"),
		) as { mcpServers: { senly?: unknown } };
		// SAFETY: senly agents add --mcp writes a Cursor JSON config containing mcpServers.
		const cursorMcp = JSON.parse(
			await readFile(join(dir, ".cursor/mcp.json"), "utf8"),
		) as { mcpServers: { senly?: unknown } };
		// SAFETY: senly agents add --mcp writes a Zed JSON config containing context_servers.
		const zedSettings = JSON.parse(
			await readFile(join(dir, ".zed/settings.json"), "utf8"),
		) as { context_servers: { senly?: unknown } };

		expect(rootMcp.mcpServers.senly).toBeDefined();
		expect(cursorMcp.mcpServers.senly).toBeDefined();
		expect(zedSettings.context_servers.senly).toBeDefined();
	});
});
