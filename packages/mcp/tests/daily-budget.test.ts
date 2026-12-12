import { afterEach, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";

import { DailyBudget } from "../src/security/daily-budget";
import { createGuardedRequester } from "../src/server/guarded-request";
import { createSenlyMcpRuntime } from "../src/server/runtime";
import { createJsonToolResultFormatter } from "../src/server/tool-results";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});
const setup = () => {
	const dir = mkdtempSync(join(tmpdir(), "senly-mcp-budget-"));
	dirs.push(dir);
	const file = join(dir, "budget.sqlite");
	writeFileSync(file, "");
	return { file, principal: "agent-1", limits: { KES: 100, USD: 30 } };
};
const impact = (amountMinorUnits: number, currency = "KES") => ({
	amountMinorUnits,
	currency,
});
it("reserves all currencies atomically and resets only on a new UTC day", async () => {
	const config = setup();
	let now = new Date("2026-12-12T23:59:59.999Z");
	const start = () => new DailyBudget(config, () => now);
	expect(
		await start().reserve("a", [impact(100), impact(31, "USD")]),
	).toContain("USD");
	expect(
		await start().reserve("b", [impact(60), impact(10), impact(30, "USD")]),
	).toBeNull();
	expect(await start().reserve("b", [impact(70)])).toContain("already");
	expect(await start().reserve("c", [impact(30)])).toBeNull();
	expect(await start().reserve("d", [impact(1)])).toContain("exceeded");
	expect(await start().reserve("e", [impact(1, "USD")])).toContain("exceeded");
	expect(await start().reserve("f", [impact(1, "EUR")])).toContain("EUR");
	expect(
		await new DailyBudget(
			{ ...config, principal: "agent-2" },
			() => now,
		).reserve("b", [impact(100)]),
	).toBeNull();
	now = new Date("2026-12-13T00:00:00.000Z");
	expect(await start().reserve("b", [impact(70)])).toContain("already");
	expect(await start().reserve("d", [impact(100)])).toBeNull();
});
it("serializes independent processes sharing a principal and file", async () => {
	const config = setup();
	const worker = join(import.meta.dir, "../src/security/daily-budget.ts");
	const results = await Promise.all(
		Array.from({ length: 6 }, async (_, i) => {
			const child = Bun.spawn(
				[
					process.execPath,
					"-e",
					`import {DailyBudget} from ${JSON.stringify(worker)};console.log(await new DailyBudget(${JSON.stringify(config)}).reserve("${i}",[{amountMinorUnits:40,currency:"KES"}])??"authorized");`,
				],
				{ stdout: "pipe", stderr: "inherit" },
			);
			const text = await new Response(child.stdout).text();
			expect(await child.exited).toBe(0);
			return text.trim();
		}),
	);
	expect(results.filter((r) => r === "authorized")).toHaveLength(2);
	expect(results.filter((r) => r.includes("exceeded"))).toHaveLength(4);
});
it("fails closed on missing storage and invalid limits", async () => {
	const config = setup();
	expect(() => new DailyBudget({ ...config, file: ":memory:" })).toThrow();
	expect(
		() =>
			new DailyBudget({
				...config,
				limits: { KES: Number.MAX_SAFE_INTEGER + 1 },
			}),
	).toThrow();
	expect(
		await new DailyBudget({ ...config, file: config.file + "missing" }).reserve(
			"k",
			[impact(1)],
		),
	).toContain("unavailable");
});
it("counts in-flight and failed sends once across runtimes, even after human approval", async () => {
	const dailyBudget = setup();
	const server = new McpServer({ name: "budget", version: "1" });
	const client = new Client(
		{ name: "reviewer", version: "1" },
		{ capabilities: { elicitation: {} } },
	);
	const [a, b] = InMemoryTransport.createLinkedPair();
	let approve = false;
	client.setRequestHandler(ElicitRequestSchema, async () =>
		approve
			? { action: "accept", content: { approved: true } }
			: { action: "decline" },
	);
	await Promise.all([server.connect(b), client.connect(a)]);
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	let sends = 0;
	const connect = () => {
		const runtime = createSenlyMcpRuntime({
			mode: "operate",
			currencyCapsMinorUnits: { KES: 50 },
			dailyBudget,
			baseUrl: "https://merchant.test",
			fetchImplementation: async () => {
				sends++;
				started.resolve();
				await release.promise;
				return Response.json({ error: "uncertain" }, { status: 503 });
			},
		});
		return createGuardedRequester(
			server,
			runtime,
			createJsonToolResultFormatter(runtime.redactor),
		);
	};
	const command = {
		method: "POST",
		path: "/payment_intents",
		toolName: "senly_call_api",
		body: { amount: 80, currency: "KES" },
		dryRun: false,
	};
	try {
		const send = connect();
		await send({ ...command, dryRun: true });
		expect((await send(command)).isError).toBe(true);
		expect(sends).toBe(0);
		approve = true;
		const first = send(command);
		await started.promise;
		const next = connect();
		const small = { ...command, body: { amount: 21, currency: "KES" } };
		expect(JSON.stringify(await next(small))).toContain("blocked_budget");
		release.resolve();
		await first;
		expect(JSON.stringify(await next(command))).toContain("already authorized");
		expect(
			JSON.stringify(await next({ ...command, idempotencyKey: "new" })),
		).toContain("blocked_budget");
		expect(
			JSON.stringify(await next({ ...command, path: "/plugins/unpriced" })),
		).toContain("blocked_budget");
		expect(sends).toBe(1);
		await next({ ...small, body: { amount: 20, currency: "KES" } });
		expect(sends).toBe(2);
	} finally {
		release.resolve();
		await client.close();
		await server.close();
	}
});
