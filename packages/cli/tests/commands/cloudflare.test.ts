import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import { runMain } from "../support/cli";

const projects: string[] = [];
async function fixture(shared = false) {
	const cwd = await mkdtemp(join(tmpdir(), "senly-cf-"));
	projects.push(cwd);
	const plugins = createRequire(import.meta.url).resolve("@senly/core/plugins");
	await writeFile(
		join(cwd, "billing.ts"),
		`
		import {cloudflare} from ${JSON.stringify(plugins)};
		export const billing={$schema:{},options:{
			appName:"Acme",baseURL:"http://localhost:3000/api/billing",
			plugins:[
				cloudflare(${shared ? '{hostname:"studio.acme.dev"}' : '{studio:{hostname:process.env.STUDIO_HOST},callbacks:{hostname:"callbacks.example.com"}}'}),
				{id:"payments",callbackIntake:[{path:"mobile/confirmation",verifyVia:"collect"}]}
			]
		}};`,
	);
	await writeFile(
		join(cwd, ".env.development"),
		"STUDIO_HOST=dev.example.com\n",
	);
	await writeFile(
		join(cwd, ".env.production"),
		"STUDIO_HOST=studio.example.com\n",
	);
	vi.stubEnv("STUDIO_HOST", undefined);
	vi.stubEnv("SENLY_TUNNEL_CLOUDFLARE_TOKEN", "deploy-secret");
	vi.stubEnv("SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID", "test");
	vi.stubEnv("SENLY_CLOUDFLARE_STUDIO_OWNER", undefined);
	return ["--json", "--cwd", cwd, "--config", "billing.ts"];
}
afterEach(async () => {
	vi.unstubAllEnvs();
	await Promise.all(
		projects
			.splice(0)
			.map((path) => rm(path, { recursive: true, force: true })),
	);
});

it("shows npm commands for Cloudflare and Studio without a global CLI install", async () => {
	vi.stubEnv("npm_config_user_agent", "npm/11.0.0");
	const cloudflare = await runMain(["cloudflare", "--help"]);
	const deploy = await runMain(["cloudflare", "deploy", "--help"]);
	const studio = await runMain(["studio", "--help"]);
	expect(cloudflare.stdout).toContain("npx @senly/cli cloudflare status");
	expect(cloudflare.stdout).toContain("npx @senly/cli cloudflare deploy");
	expect(deploy.stdout).toContain(
		"npx @senly/cli cloudflare deploy --production",
	);
	expect(deploy.stdout).toContain("npx @senly/cli studio --production");
	expect(studio.stdout).toContain("npx @senly/cli studio --local");
});

it("deploys exactly one script and domain for a shared hostname and never prints the relay key", async () => {
	const args = await fixture(true);
	const cwd = args[2];
	if (!cwd) throw new Error("Missing fixture project");
	const root = join(cwd, "node_modules/@senly/studio");
	for (const folder of ["ui", "reference"]) {
		const dist = join(root, folder, "dist");
		await mkdir(join(dist, "assets"), { recursive: true });
		await writeFile(join(dist, "index.html"), "<head></head>");
	}
	await writeFile(join(root, "package.json"), '{"name":"@senly/studio"}');
	vi.stubEnv("NODE_ENV", "development");
	const hostname = "studio.acme.dev";
	const url = "https://" + hostname;
	const status = await runMain(["cloudflare", "status", ...args]);
	expect(JSON.parse(status.stdout)).toMatchObject({
		studio: url,
		callbacks: url,
	});
	for (const flag of ["--callbacks-only", "--studio-only"]) {
		const result = await runMain(["cloudflare", "deploy", flag, ...args]);
		expect(result.code).toBe(2);
		expect(result.stderr).toContain("together");
	}
	const writes: string[] = [];
	let secret = "";
	const mock = vi
		.spyOn(globalThis, "fetch")
		.mockImplementation(async (input, init) => {
			const path =
				new URL(String(input)).pathname.split("/client/v4/")[1] ?? "";
			const ok = <T>(result: T) => Response.json({ success: true, result });
			if (init?.method) writes.push(path);
			if (path.endsWith("/settings"))
				return new Response(null, { status: 404 });
			if (path.endsWith("/domains") || path.startsWith("zones/")) return ok([]);
			if (path === "zones") return ok([{ id: "zone", name: "acme.dev" }]);
			if (path.endsWith("/assets-upload-session"))
				return ok({ jwt: "complete", buckets: [] });
			if (path.endsWith("/subdomain") || path.endsWith("/domains/records"))
				return ok({});
			if (init?.body instanceof FormData) {
				const file = init.body.get("metadata");
				if (!(file instanceof Blob)) throw new Error("Missing metadata");
				const data = JSON.parse(await file.text());
				expect(data.assets.config.run_worker_first).toBe(true);
				expect(init.body.has("relay.mjs")).toBe(true);
				expect(init.body.has("gateway.mjs")).toBe(true);
				expect(data.bindings).toContainEqual({
					type: "plain_text",
					name: "EXPOSE",
					text: "callbacks",
				});
				expect(data.bindings).toContainEqual({
					type: "plain_text",
					name: "CALLBACKS",
					text: JSON.stringify([
						{
							path: "/api/billing/mobile/confirmation",
							kind: "event",
							relay: { delivery: "forward", label: "plugin" },
						},
					]),
				});
				secret = data.bindings.find(
					(binding: { name: string }) => binding.name === "RELAY_KEY",
				).text;
				return ok({});
			}
			throw new Error("unexpected request " + path);
		});
	try {
		const result = await runMain(["cloudflare", "deploy", ...args]);
		expect(result.code, result.stderr).toBe(0);
		const deployed = JSON.parse(result.stdout);
		expect(deployed.studio.url).toBe(url);
		expect(deployed.callbacks).toEqual(deployed.studio);
		const script =
			"accounts/test/workers/scripts/" + deployed.studio.workerName;
		expect(writes).toEqual([
			script + "/assets-upload-session",
			script,
			script + "/subdomain",
			script + "/domains/records",
		]);
		expect(secret).toHaveLength(43);
		expect(result.stdout + result.stderr).not.toContain(secret);
		expect(result.stdout + result.stderr).not.toContain("deploy-secret");
	} finally {
		mock.mockRestore();
	}
});

it("reports the configured development hosts without access credentials", async () => {
	const args = await fixture();
	const result = await runMain(["cloudflare", "status", ...args]);
	expect(result.code).toBe(0);
	expect(result.stdout + result.stderr).not.toContain("deploy-secret");
	expect(JSON.parse(result.stdout)).toMatchObject({
		studio: "https://dev.example.com",
		callbacks: "https://callbacks.example.com",
		deployment: "unchecked",
	});
});

it("selects production settings without loading development overrides or advertising the test relay", async () => {
	const args = await fixture();
	const result = await runMain([
		"cloudflare",
		"status",
		"--production",
		...args,
	]);
	expect(result.code).toBe(0);
	expect(JSON.parse(result.stdout)).toMatchObject({
		studio: "https://studio.example.com",
		callbacks: null,
	});
});

it("stops a production deployment with no owner before contacting Cloudflare", async () => {
	const args = await fixture();
	vi.stubEnv("NODE_ENV", "production");
	const result = await runMain([
		"cloudflare",
		"deploy",
		"--production",
		...args,
	]);
	expect(result.code).not.toBe(0);
	expect(result.stderr).toContain("studio.owner");
	expect(result.stdout + result.stderr).not.toContain("deploy-secret");
});

it("refuses to expose test callbacks as part of a production deployment", async () => {
	const result = await runMain([
		"cloudflare",
		"deploy",
		"--production",
		"--callbacks-only",
		"--json",
	]);
	expect(result.code).toBe(2);
	expect(result.stderr).toContain("--callbacks-only");
});
