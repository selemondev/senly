import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { buildMcpLaunchArgs } from "../../src/commands/mcp";
import { runMain } from "../support/cli";

const tempDirs: string[] = [];

afterEach(async () => {
	await Promise.all(
		tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
	);
});

describe("senly mcp command", () => {
	it("builds stdio and http launch arguments cleanly", () => {
		const args = buildMcpLaunchArgs({
			mode: "dev",
			transport: "http",
			baseUrl: "https://billing.acme.test",
			workspace: "/tmp/app",
			host: "127.0.0.1",
			port: "3845",
			path: "/mcp",
			stateful: true,
			auditLog: "/tmp/audit.jsonl",
		});

		expect(args).toContain("--mode");
		expect(args).toContain("dev");
		expect(args).toContain("--transport");
		expect(args).toContain("http");
		expect(args).toContain("--base-url");
		expect(args).toContain("https://billing.acme.test");
		expect(args).toContain("--stateful");
		expect(args).toContain("--audit-log");
		expect(args).toContain("/tmp/audit.jsonl");
	});

	it("prints ready-to-paste Zed context_servers and Grok Build / Claude mcpServers configs", async () => {
		const dir = await mkdtemp(join(tmpdir(), "senly-cli-mcp-"));
		tempDirs.push(dir);

		const zedResult = await runMain([
			"mcp",
			"--cwd",
			dir,
			"--base-url",
			"https://billing.acme.test",
			"--print-config",
			"zed",
		]);
		expect(zedResult.code).toBe(0);
		const zedJson = JSON.parse(zedResult.stdout) as {
			context_servers?: { senly?: { args: string[] } };
		};
		expect(zedJson.context_servers?.senly?.args).toContain(
			"https://billing.acme.test",
		);

		const cursorResult = await runMain([
			"mcp",
			"--cwd",
			dir,
			"--base-url",
			"https://billing.acme.test",
			"--print-config",
			"cursor",
		]);
		expect(cursorResult.code).toBe(0);
		const cursorJson = JSON.parse(cursorResult.stdout) as {
			mcpServers?: { senly?: { args: string[] } };
		};
		expect(cursorJson.mcpServers?.senly?.args).toContain("@senly/mcp");
	});
});
