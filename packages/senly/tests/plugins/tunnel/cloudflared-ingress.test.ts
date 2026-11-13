import { mkdirSync } from "node:fs";
import { chmod, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { getRouterEndpoints } from "@/core/api";
import {
	buildIngressConfig,
	startConnector,
} from "@/core/plugins/tunnel/cloudflared";
import { DARAJA_CALLBACK_PATHS } from "@/core/providers/daraja/callback-paths";
import type { PaymentContext } from "@/core/types/context";

type IngressRule = { path?: string; service: string };

const parseRules = (config: string): IngressRule[] =>
	(JSON.parse(config) as { ingress: IngressRule[] }).ingress;

const exposes = (rules: IngressRule[], path: string): boolean => {
	const rule = rules.find((candidate) =>
		candidate.path ? new RegExp(candidate.path).test(path) : true,
	);
	return rule?.service.startsWith("http://") ?? false;
};

const dirs: string[] = [];

afterEach(async () => {
	await Promise.all(
		dirs
			.splice(0)
			.map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {})),
	);
});

describe("cloudflared ingress", () => {
	const rules = parseRules(
		buildIngressConfig({
			origin: "http://localhost:3000",
			basePath: "/api/billing",
		}),
	);

	it("forwards the Daraja callback routes", () => {
		for (const path of [
			"/api/billing/payment_intents/callback",
			"/api/billing/payment_intents/callback/",
			"/api/billing/providers/daraja/c2b/confirmation",
			"/api/billing/providers/daraja/c2b/validation",
		]) {
			expect(exposes(rules, path), path).toBe(true);
		}
	});

	it("answers 404 for every other route, including the public test-clock routes", () => {
		for (const path of [
			"/",
			"/api/billing/test_clocks",
			"/api/billing/test_clocks/clk_1/advance",
			"/api/billing/customers",
			"/api/billing/tunnel/status",
			"/api/billing/tunnel/events",
			"/api/billing/payment_intents/callbackx",
			"/api/billing/payment_intents/callback/extra",
			"/api/billing/payment_intents",
			"/payment_intents/callback",
			"/other/api/billing/payment_intents/callback",
		]) {
			expect(exposes(rules, path), path).toBe(false);
		}
		expect(rules.at(-1)).toEqual({ service: "http_status:404" });
	});

	it("covers only routes the app serves", () => {
		// SAFETY: getRouterEndpoints reads only options and pluginNamespaces.
		const context = {
			options: { appName: "Acme", version: "2026-08-27" },
			pluginNamespaces: {},
		} as unknown as PaymentContext;
		const served = Object.values(getRouterEndpoints(context)).flatMap(
			(endpoint) =>
				typeof endpoint === "function" && "path" in endpoint
					? [String(endpoint.path)]
					: [],
		);
		for (const path of DARAJA_CALLBACK_PATHS) {
			expect(served).toContain(`/${path}`);
		}
	});

	it("matches callback routes at the root when the app has no base path", () => {
		const rootRules = parseRules(
			buildIngressConfig({ origin: "http://localhost:3000", basePath: "/" }),
		);
		expect(exposes(rootRules, "/payment_intents/callback")).toBe(true);
		expect(exposes(rootRules, "/test_clocks")).toBe(false);
	});

	it("matches the base path literally", () => {
		const dotted = parseRules(
			buildIngressConfig({
				origin: "http://localhost:3000",
				basePath: "/v1.0",
			}),
		);
		expect(exposes(dotted, "/v1.0/payment_intents/callback")).toBe(true);
		expect(exposes(dotted, "/v1x0/payment_intents/callback")).toBe(false);
	});
});

describe("cloudflared connector ingress file", () => {
	const sandbox = async () => {
		const dir = join(
			tmpdir(),
			`senly-cloudflared-ingress-${process.pid}-${Math.random().toString(36).slice(2)}`,
		);
		await mkdir(dir, { recursive: true });
		dirs.push(dir);
		return dir;
	};

	it("starts cloudflared with an ingress file instead of the whole-origin url flag", async () => {
		const dir = await sandbox();
		mkdirSync(dir, { recursive: true });
		const binary = join(dir, "cloudflared-stub");
		await writeFile(
			binary,
			`#!/bin/sh\necho "$@" > "${dir}/argv"\nfor arg in "$@"; do if [ "$prev" = "--config" ]; then cp "$arg" "${dir}/config"; echo "$arg" > "${dir}/config-path"; fi; prev="$arg"; done\necho "Registered tunnel connection" >&2\nsleep 30\n`,
		);
		await chmod(binary, 0o755);

		const connector = startConnector({
			binary,
			token: "tok",
			origin: "http://localhost:4000",
			basePath: "/api/billing",
			restart: false,
		});
		await connector.ready;

		const argv = (await readFile(`${dir}/argv`, "utf8")).trim();
		expect(argv).not.toContain("--url");
		expect(argv).toMatch(/^tunnel --no-autoupdate --config \S+ run$/);

		const ingress = parseRules(await readFile(`${dir}/config`, "utf8"));
		expect(exposes(ingress, "/api/billing/payment_intents/callback")).toBe(
			true,
		);
		expect(exposes(ingress, "/api/billing/test_clocks")).toBe(false);

		const configPath = (await readFile(`${dir}/config-path`, "utf8")).trim();
		await connector.stop();
		await expect(stat(configPath)).rejects.toThrow(/ENOENT/);
	});
});
