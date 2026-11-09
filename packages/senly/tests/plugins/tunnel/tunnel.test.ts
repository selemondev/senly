import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CloudflarePlugin } from "@/core/plugins/tunnel";
import { cloudflare } from "@/core/plugins/tunnel";
import { createCloudflareClient } from "@/core/plugins/tunnel/cloudflare";
import {
	provisionTunnel,
	resolveTunnelConfig,
	slugifyAppName,
} from "@/core/plugins/tunnel/reconcile";
import type { SenlyPluginContext } from "@/core/plugins/types";
import { createRuntimeEvents } from "@/core/runtime/events";
import { tunnelEventsToken } from "@/core/security";

const envelope = <T>(result: T) =>
	new Response(JSON.stringify({ success: true, result, errors: [] }), {
		status: 200,
	});

const stubConnector = async (): Promise<string> => {
	const dir = join(
		tmpdir(),
		`senly-tunnel-test-${process.pid}-${Math.random().toString(36).slice(2)}`,
	);
	await mkdir(dir, { recursive: true });
	const path = join(dir, "cloudflared-stub");
	await writeFile(
		path,
		'#!/bin/sh\necho "Registered tunnel connection" >&2\nsleep 30\n',
	);
	await chmod(path, 0o755);
	createdSandboxes.push(dir);
	return path;
};

const createdSandboxes: string[] = [];

const makeCtx = (): SenlyPluginContext =>
	({
		pluginId: "tunnel",
		namespace: "tunnel",
		appName: "My App!",
		baseURL: "http://localhost:3000",
		version: "2026-08-27",
		runtimeEvents: createRuntimeEvents(),
		logger: {
			info: () => {},
			warn: () => {},
			error: () => {},
			debug: () => {},
		},
	}) as unknown as SenlyPluginContext;

const ENV_KEYS = [
	"SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID",
	"SENLY_TUNNEL_CLOUDFLARE_TOKEN",
	"SENLY_TUNNEL_CLOUDFLARE_HOSTNAME",
	"SENLY_TUNNEL_CLOUDFLARE_WORKER_NAME",
	"SENLY_TUNNEL_CLOUDFLARED_PATH",
	"NODE_ENV",
] as const;

const readStatus = async (
	plugin: CloudflarePlugin,
	ctx: SenlyPluginContext,
): Promise<unknown> => {
	const tree = plugin.endpoints?.(ctx);
	if (!tree) throw new Error("missing tunnel endpoints");
	return tree.status({
		headers: new Headers(),
		context: { options: { version: "2026-08-27" } },
	});
};

describe("tunnel plugin", () => {
	const savedEnv: Record<string, string | undefined> = {};

	beforeEach(() => {
		for (const key of ENV_KEYS) {
			savedEnv[key] = process.env[key.replace(" ", "")];
		}
	});

	afterEach(async () => {
		for (const key of ENV_KEYS) {
			const restored = savedEnv[key];
			const name = key.replace(" ", "");
			if (restored === undefined) delete process.env[name];
			else process.env[name] = restored;
		}
		await Promise.all(
			createdSandboxes
				.splice(0)
				.map((dir) =>
					rm(dir, { recursive: true, force: true }).catch(() => {}),
				),
		);
	});

	const setEnv = () => {
		process.env.NODE_ENV = "development";
		process.env.SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID = "acct1";
		process.env.SENLY_TUNNEL_CLOUDFLARE_TOKEN = "tok";
		process.env.SENLY_TUNNEL_CLOUDFLARE_HOSTNAME = "senly.myapp.dev";
	};

	it("slugifies the app name for the default tunnel name", () => {
		expect(slugifyAppName("My App!")).toBe("my-app");
		expect(slugifyAppName("   ")).toBe("app");
	});

	it("rejects missing environment variables by name", () => {
		process.env.NODE_ENV = "development";
		delete process.env.SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID;
		delete process.env.SENLY_TUNNEL_CLOUDFLARE_TOKEN;
		process.env.SENLY_TUNNEL_CLOUDFLARE_HOSTNAME = "senly.myapp.dev";

		expect(() => resolveTunnelConfig("My App!")).toThrow(
			/SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID, SENLY_TUNNEL_CLOUDFLARE_TOKEN/,
		);
	});

	it("derives the tunnel name from the app when unset", () => {
		setEnv();
		const config = resolveTunnelConfig("My App!");
		expect(config).toMatchObject({
			accountId: "acct1",
			hostname: "senly.myapp.dev",
			tunnelName: "senly-my-app",
		});
	});

	it("reuses an existing tunnel and provisions DNS deterministically", async () => {
		setEnv();
		const config = resolveTunnelConfig("My App!");
		const { client, requests } = mockClient();

		const result = await provisionTunnel({ config, client });

		expect(result.url).toBe("https://senly.myapp.dev");
		expect(result.tunnelId).toBe("t1");
		expect(result.connectorToken).toBe("connector-token");
		expect(
			requests.some((request) => request.path.includes("POST")) ||
				requests.filter((request) => request.method).length,
		).toBeGreaterThan(0);
		expect(
			requests.filter((request) => request.path.includes("cfd_tunnel?name=")),
		).toHaveLength(1);
	});

	it("emits tunnel.connected and reports status through plugin init", async () => {
		setEnv();
		process.env.SENLY_TUNNEL_CLOUDFLARED_PATH = await stubConnector();
		mockGlobalCloudflare();

		const ctx = makeCtx();
		const events: Array<{ type: string; data: unknown }> = [];
		ctx.runtimeEvents.subscribe((event) => events.push(event));

		const plugin = cloudflare();
		await plugin.init?.(ctx);

		expect(events).toContainEqual(
			expect.objectContaining({
				type: "tunnel.connected",
				data: { url: "https://senly.myapp.dev" },
			}),
		);
		expect(await readStatus(plugin, ctx)).toMatchObject({
			state: "connected",
			url: "https://senly.myapp.dev",
		});

		const tree = plugin.endpoints?.(ctx);
		if (!tree) throw new Error("missing tunnel endpoints");
		const stream: unknown = await tree.events({
			headers: new Headers({
				authorization: `Bearer ${tunnelEventsToken("instance-secret")}`,
			}),
			context: {
				secret: "instance-secret",
				runtimeEvents: ctx.runtimeEvents,
				options: { version: "2026-08-27" },
			},
		});
		if (!(stream instanceof Response) || !stream.body) {
			throw new Error("events endpoint did not return a stream");
		}
		const reader = stream.body.getReader();
		const { value } = await reader.read();
		await reader.cancel();
		const frame = new TextDecoder().decode(value);
		expect(frame).toContain("event: tunnel.connected");
		expect(frame).toContain('"url":"https://senly.myapp.dev"');
	});

	it("reports error with the cause when provisioning the tunnel fails", async () => {
		setEnv();
		const realFetch = globalThis.fetch;
		globalThis.fetch = (async () =>
			new Response(
				JSON.stringify({
					success: false,
					result: null,
					errors: [{ code: 10000, message: "Authentication error" }],
				}),
				{ status: 403 },
			)) as unknown as typeof fetch;
		stubs.push(realFetch);
		const ctx = makeCtx();
		const plugin = cloudflare();

		const error = await Promise.resolve(plugin.init?.(ctx)).then(
			() => null,
			(caught: unknown) => caught,
		);

		expect(error).toBeInstanceOf(Error);
		expect(await readStatus(plugin, ctx)).toEqual({
			state: "error",
			message: (error as Error).message,
		});
	});

	it("stops the previous connector when init runs again in the same process", async () => {
		setEnv();
		const dir = join(
			tmpdir(),
			`senly-tunnel-reload-${process.pid}-${Math.random().toString(36).slice(2)}`,
		);
		await mkdir(dir, { recursive: true });
		createdSandboxes.push(dir);
		const binary = join(dir, "cloudflared-stub");
		await writeFile(
			binary,
			`#!/bin/sh\necho $$ >> ${dir}/pids\ntrap "exit 0" TERM\necho "Registered tunnel connection" >&2\ni=0\nwhile [ $i -lt 300 ]; do sleep 0.1; i=$((i+1)); done\n`,
		);
		await chmod(binary, 0o755);
		process.env.SENLY_TUNNEL_CLOUDFLARED_PATH = binary;
		mockGlobalCloudflare();

		await cloudflare().init?.(makeCtx());
		await cloudflare().init?.(makeCtx());

		const [first, second] = (await readFile(join(dir, "pids"), "utf8"))
			.trim()
			.split("\n")
			.map(Number);
		const alive = (pid: number | undefined) => {
			try {
				process.kill(pid ?? -1, 0);
				return true;
			} catch {
				return false;
			}
		};
		try {
			expect(alive(first)).toBe(false);
			expect(alive(second)).toBe(true);
		} finally {
			for (const pid of [first, second]) {
				if (alive(pid)) process.kill(pid ?? -1, "SIGTERM");
			}
		}
	});

	const pidStub = async (script: (dir: string) => string) => {
		const dir = join(
			tmpdir(),
			`senly-tunnel-pids-${process.pid}-${Math.random().toString(36).slice(2)}`,
		);
		await mkdir(dir, { recursive: true });
		createdSandboxes.push(dir);
		const binary = join(dir, "cloudflared-stub");
		await writeFile(
			binary,
			`#!/bin/sh\necho $$ >> ${dir}/pids\n${script(dir)}`,
		);
		await chmod(binary, 0o755);
		process.env.SENLY_TUNNEL_CLOUDFLARED_PATH = binary;
		const pids = async () =>
			(await readFile(join(dir, "pids"), "utf8").catch(() => ""))
				.trim()
				.split("\n")
				.filter(Boolean)
				.map(Number);
		return { pids };
	};

	const isAlive = (pid: number) => {
		try {
			process.kill(pid, 0);
			return true;
		} catch {
			return false;
		}
	};

	const loggingCtx = () => {
		const ctx = makeCtx();
		const warnings: string[] = [];
		const errors: unknown[] = [];
		ctx.logger.warn = (message: string) => {
			warnings.push(message);
		};
		ctx.logger.error = (...args: unknown[]) => {
			errors.push(args);
		};
		return { ctx, warnings, errors };
	};

	it("keeps one connector and warns once when two inits race in the same process", async () => {
		setEnv();
		const { pids } = await pidStub(
			() =>
				'trap "exit 0" TERM\nsleep 0.3\necho "Registered tunnel connection" >&2\ni=0\nwhile [ $i -lt 300 ]; do sleep 0.1; i=$((i+1)); done\n',
		);
		mockGlobalCloudflare();
		const first = loggingCtx();
		const second = loggingCtx();

		try {
			await Promise.all([
				cloudflare().init?.(first.ctx),
				cloudflare().init?.(second.ctx),
			]);
			await vi.waitFor(async () =>
				expect((await pids()).filter(isAlive)).toHaveLength(1),
			);
			expect(first.warnings).toEqual([
				"Tunnel connection stopped before it connected: a newer start of the app replaced it.",
			]);
			expect(second.warnings).toEqual([]);
			expect([...first.errors, ...second.errors]).toEqual([]);
		} finally {
			for (const pid of (await pids()).filter(isAlive)) {
				process.kill(pid, "SIGTERM");
			}
		}
	});

	it("streams tunnel.disconnected and tunnel.connected when cloudflared drops and reconnects", async () => {
		setEnv();
		const { pids } = await pidStub(
			(dir) =>
				`echo "Registered tunnel connection" >&2\nif [ "$(wc -l < ${dir}/pids)" -lt 2 ]; then exit 1; fi\ntrap "exit 0" TERM\ni=0\nwhile [ $i -lt 300 ]; do sleep 0.1; i=$((i+1)); done\n`,
		);
		mockGlobalCloudflare();
		const ctx = makeCtx();
		const events: Array<{ type: string; data: unknown }> = [];
		ctx.runtimeEvents.subscribe((event) => events.push(event));
		const plugin = cloudflare();

		try {
			await plugin.init?.(ctx);
			await vi.waitFor(
				() =>
					expect(events.map((event) => event.type)).toEqual([
						"tunnel.connected",
						"tunnel.disconnected",
						"tunnel.connected",
					]),
				{ timeout: 3_000 },
			);
			expect(events[1]?.data).toEqual({
				url: "https://senly.myapp.dev",
				retryInMs: 1_000,
			});
			expect(await readStatus(plugin, ctx)).toMatchObject({
				state: "connected",
			});
		} finally {
			for (const pid of (await pids()).filter(isAlive)) {
				process.kill(pid, "SIGTERM");
			}
		}
	});

	it.each(["SENLY_STUDIO", "SENLY_INTROSPECT"])(
		"starts no connector when %s=1",
		async (flag) => {
			setEnv();
			const { pids } = await pidStub(
				() => 'echo "Registered tunnel connection" >&2\nsleep 30\n',
			);
			const fetched: string[] = [];
			const realFetch = globalThis.fetch;
			globalThis.fetch = (async (path: string | URL | Request) => {
				fetched.push(String(path));
				return envelope([]);
			}) as typeof fetch;
			stubs.push(realFetch);
			const saved = process.env[flag];
			process.env[flag] = "1";
			const ctx = makeCtx();
			const events: Array<{ type: string }> = [];
			ctx.runtimeEvents.subscribe((event) => events.push(event));
			const plugin = cloudflare();

			try {
				await plugin.init?.(ctx);
			} finally {
				if (saved === undefined) delete process.env[flag];
				else process.env[flag] = saved;
			}

			expect(await pids()).toEqual([]);
			expect(fetched).toEqual([]);
			expect(events).toEqual([]);
			expect(await readStatus(plugin, ctx)).toEqual({ state: "disabled" });
		},
	);

	it("no-ops outside development", async () => {
		setEnv();
		process.env.NODE_ENV = "production";

		const ctx = makeCtx();
		const events: Array<{ type: string }> = [];
		ctx.runtimeEvents.subscribe((event) => events.push(event));

		const plugin = cloudflare();
		await plugin.init?.(ctx);

		expect(events).toHaveLength(0);
		expect(await readStatus(plugin, ctx)).toEqual({ state: "disabled" });
	});
});

function mockClient() {
	const requests: Array<{ path: string; method?: string }> = [];
	const client = createCloudflareClient({
		accountId: "acct1",
		apiToken: "tok",
		fetch: async (path, init) => {
			requests.push({ path, method: init?.method });
			if (path.includes("/zones?"))
				return envelope([{ id: "z1", name: "myapp.dev" }]);
			if (path.includes("?name="))
				return envelope([
					{ id: "t1", name: "senly-my-app", status: "healthy" },
				]);
			if (path.includes("/token")) return envelope("connector-token");
			if (path.includes("dns_records"))
				return envelope({ id: "r1", type: "CNAME" });
			return envelope([]);
		},
	});
	return { client, requests };
}

function mockGlobalCloudflare() {
	vi_stubGlobalFetch();
}

function vi_stubGlobalFetch() {
	const realFetch = globalThis.fetch;
	globalThis.fetch = (async (
		path: string | URL | Request,
		init?: RequestInit,
	) => {
		const pathString = String(path);
		if (pathString.includes("/zones?"))
			return envelope([{ id: "z1", name: "myapp.dev" }]);
		if (pathString.includes("?name="))
			return envelope([{ id: "t1", name: "senly-my-app", status: "healthy" }]);
		if (pathString.includes("/token")) return envelope("connector-token");
		if (pathString.includes("dns_records"))
			return envelope({ id: "r1", type: "CNAME" });
		return realFetch(path, init);
	}) as typeof fetch;
	stubs.push(realFetch);
}

const stubs: Array<typeof fetch> = [];

afterEach(() => {
	while (stubs.length > 0) {
		globalThis.fetch = stubs.pop() as typeof fetch;
	}
});
