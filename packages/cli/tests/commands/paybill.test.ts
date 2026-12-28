import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useNpxRunner } from "../npx-runner";
import { type CliRun, runMain } from "../support/cli";

useNpxRunner();

let dir: string;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "senly-paybill-"));
});

afterEach(async () => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	await rm(dir, { recursive: true, force: true });
});

const billing = async (options: string): Promise<void> => {
	const path = join(dir, "src/billing.ts");
	await mkdir(dirname(path), { recursive: true });
	await writeFile(
		path,
		`export const billing = { $schema: {}, options: ${options} };\n`,
	);
};

const run = (...args: string[]): Promise<CliRun> =>
	runMain(["paybill", "register-urls", "--cwd", dir, "--json", ...args], {
		env: { SENLY_URL: undefined, DARAJA_BUSINESS_SHORT_CODE: "600000" },
	});

describe("paybill register-urls", () => {
	it("submits the same test URLs advertised by providers status through a development tunnel", async () => {
		const { resolve } = createRequire(import.meta.url);
		await writeFile(
			join(dir, "billing.ts"),
			`import {daraja} from ${JSON.stringify(resolve("@senly/provider/daraja"))};
			export const billing = { $schema:{}, options:{
				baseURL:"http://localhost:3000", plugins:[{id:"tunnel"}],
				providers:{shop:daraja()},
			} };`,
		);
		for (const [name, value] of Object.entries({
			NODE_ENV: "development",
			SENLY_TUNNEL_CLOUDFLARE_HOSTNAME: "dev.shop.example",
			DARAJA_BUSINESS_SHORT_CODE: "600000",
			DARAJA_CONSUMER_KEY: "key",
			DARAJA_CONSUMER_SECRET: "secret",
			DARAJA_PASS_KEY: "pass",
			DARAJA_CALLBACK_TOKEN_SECRET: "test-secret-for-shop-daraja-callbacks",
			DARAJA_C2B_ENABLED: "true",
		}))
			vi.stubEnv(name, value);
		const submitted: unknown[] = [];
		vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
			if (init.method === "GET")
				return Response.json({ access_token: "mock", expires_in: 3600 });
			submitted.push(JSON.parse(String(init.body)));
			return Response.json(
				{
					errorCode: "500.003.1001",
					errorMessage: "URLs are already registered",
				},
				{ status: 500 },
			);
		});
		const status = await runMain([
			"providers",
			"status",
			"--cwd",
			dir,
			"--json",
		]);
		expect(status.code).toBe(0);
		const advertised: { name: string; url?: string }[] = JSON.parse(
			status.stdout,
		).callbacks;
		const url = (name: string) =>
			advertised.find((route) => route.name === name)?.url;
		expect(url("c2bConfirmation")).toContain(
			"https://dev.shop.example/api/billing/scopes/",
		);
		const result = await run();
		expect(result.code).toBe(0);
		expect(submitted).toEqual([
			expect.objectContaining({
				ValidationURL: url("c2bValidation"),
				ConfirmationURL: url("c2bConfirmation"),
			}),
		]);
	});

	it("refuses a response type other than completed or cancelled", async () => {
		await billing(`{ baseURL: "https://shop.example.co.ke" }`);

		const result = await run("--response-type", "ignore");

		expect(result.code).not.toBe(0);
		expect(result.stdout + result.stderr).toContain("Unknown response type");
	});

	it("refuses an app address that M-PESA cannot reach, before calling M-PESA", async () => {
		await billing(`{ baseURL: "http://localhost:3000" }`);

		const result = await run();

		expect(result.code).not.toBe(0);
		expect(result.stdout + result.stderr).toContain("paybill_url_invalid");
	});

	it("requires a configured Daraja provider even when the app has a public URL", async () => {
		await billing(`{baseURL:"https://shop.example.co.ke",providers:{}}`);
		const result = await run();
		expect(result.code).not.toBe(0);
		expect(result.stdout + result.stderr).toContain(
			"Configure one Daraja provider",
		);
	});
});
