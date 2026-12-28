import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { it, expect, vi } from "vitest";

import { runMain } from "../support/cli";

it("ignores unregistered credentials and preserves the project flags", async () => {
	const dir = await mkdtemp(join(tmpdir(), "senly providers "));
	try {
		vi.stubEnv("SENLY_BASE_ADDRESS", undefined);
		await writeFile(
			join(dir, "custom.ts"),
			"export const billing = { $schema: {}, options: {} };",
		);
		await writeFile(
			join(dir, ".env"),
			"SENLY_BASE_ADDRESS=invalid-private-value\n",
		);
		const flags = ["--cwd", dir, "--config", "custom.ts"];
		const result = await runMain(["providers", "status", "--json", ...flags]);
		expect(result.code).toBe(0);
		expect(result.stderr + result.stdout).not.toContain(
			"invalid-private-value",
		);
		const report = JSON.parse(result.stdout);
		expect(report.networks).toEqual([]);
		expect(report.callbacks).toEqual([]);
		const human = await runMain(["providers", "status", ...flags]);
		expect(human.stdout + human.stderr).toContain("providers in createSenly");
		expect(report.next[0].argv.slice(-5)).toEqual(["doctor", ...flags]);
	} finally {
		vi.unstubAllEnvs();
		await rm(dir, { recursive: true, force: true });
	}
});

it("shows the Paystack webhook and labels Daraja callbacks as automatic", async () => {
	const dir = await mkdtemp(join(tmpdir(), "senly providers "));
	const { resolve } = createRequire(import.meta.url);
	try {
		vi.stubEnv("PAYSTACK_SECRET_KEY", "sk_live_private-fixture-value");
		vi.stubEnv("PAYSTACK_INTEGRATION_ID", "123");
		await writeFile(
			join(dir, "billing.ts"),
			`import { paystack } from ${JSON.stringify(resolve("@senly/provider/paystack"))};
			import { daraja } from ${JSON.stringify(resolve("@senly/provider/daraja"))};
			export const billing = { $schema: {}, options: {
				baseURL: "https://checkout.example.test", basePath: "/custom/billing",
				mode: "live", providers: { cards: paystack({ channel: "card" }), mobile: daraja() },
			} };`,
		);
		const args = [
			"providers",
			"status",
			"--cwd",
			dir,
			"--config",
			"billing.ts",
		];
		const json = await runMain([...args, "--json"]);
		expect(json.code).toBe(0);
		const report = JSON.parse(json.stdout);
		expect(report.mode).toBe("live");
		expect(report.networks).toEqual([
			expect.objectContaining({
				provider: "Paystack",
				slug: "card",
				state: "active",
			}),
			expect.objectContaining({ provider: "M-PESA", slug: "mpesa" }),
		]);
		const base = "https://checkout.example.test/custom/billing/providers";
		const url = `${base}/cards/webhook`;
		expect(report.callbacks).toEqual([
			{
				provider: "Paystack",
				registration: "cards",
				name: "webhook",
				method: "POST",
				url,
			},
			...["stk", "reversal"].map((name) => ({
				provider: "M-PESA",
				registration: "mobile",
				name,
				method: "POST",
				automatic: true,
			})),
		]);
		const human = await runMain(args);
		expect(human.code).toBe(0);
		const output = human.stdout + human.stderr;
		expect(output).toContain("cards / webhook (POST)");
		expect(output).toMatch(
			/mobile \/ stk \(POST\)\s+Automatic \(no setup required\)/,
		);
		expect(output).toMatch(
			/mobile \/ reversal \(POST\)\s+Automatic \(no setup required\)/,
		);
		expect(output).not.toContain(`${base}/mobile/`);
		expect(output.split(url)).toHaveLength(2);
		expect(output + json.stdout + json.stderr).not.toContain(
			"private-fixture-value",
		);
	} finally {
		vi.unstubAllEnvs();
		await rm(dir, { recursive: true, force: true });
	}
});

it("explains overlapping channels in the billing file without printing callback URLs", async () => {
	const dir = await mkdtemp(join(tmpdir(), "senly providers "));
	const { resolve } = createRequire(import.meta.url);
	try {
		await writeFile(
			join(dir, "billing.ts"),
			`import { paystack } from ${JSON.stringify(resolve("@senly/provider/paystack"))};
			import { daraja } from ${JSON.stringify(resolve("@senly/provider/daraja"))};
			export const billing = { $schema: {}, options: {
				baseURL: "https://checkout.example.test",
				providers: { cards: paystack(), mobile: daraja() },
			} };`,
		);
		const result = await runMain([
			"providers",
			"status",
			"--cwd",
			dir,
			"--config",
			"billing.ts",
			"--json",
		]);
		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		expect(JSON.parse(result.stderr)).toMatchObject({
			reason: "invalid_config",
			message: expect.stringContaining("channel option"),
		});
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

it("reports a development simulator without routing live payments to it", async () => {
	const dir = await mkdtemp(join(tmpdir(), "senly providers "));
	const { resolve } = createRequire(import.meta.url);
	try {
		vi.stubEnv("NODE_ENV", "development");
		await writeFile(
			join(dir, "billing.ts"),
			`
			import { simulator } from ${JSON.stringify(resolve("@senly/provider/testing"))};
			import { daraja } from ${JSON.stringify(resolve("@senly/provider/daraja"))};
			export const billing = { $schema: {}, options: {
				testClocks: true, providers: { mobile: simulator(daraja()) }
			} };
		`,
		);
		const args = [
			"providers",
			"status",
			"--cwd",
			dir,
			"--config",
			"billing.ts",
		];
		const status = await runMain([...args, "--json"]);
		expect(status.code, status.stderr).toBe(0);
		expect(JSON.parse(status.stdout)).toMatchObject({
			networks: [{ state: "simulated", issues: [] }],
			callbacks: [],
		});
		const human = await runMain(args);
		expect(human.stdout + human.stderr).toContain("Test clocks only");
		vi.stubEnv("NODE_ENV", "production");
		expect((await runMain(args)).code).not.toBe(0);
	} finally {
		vi.unstubAllEnvs();
		await rm(dir, { recursive: true, force: true });
	}
});
