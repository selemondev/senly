import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CloudflarePlugin } from "@/core/plugins/tunnel";
import { createTunnelPlugin } from "@/core/plugins/tunnel";
import { runningRelays } from "@/core/plugins/tunnel/connectors";
import type {
	provisionRelay,
	RelayProvisionResult,
} from "@/core/plugins/tunnel/reconcile";
import {
	resolveTunnelConfig,
	slugifyAppName,
} from "@/core/plugins/tunnel/reconcile";
import { providerCallbackBase } from "@/core/plugins/tunnel/tunnel-url";
import type { SenlyPluginContext } from "@/core/plugins/types";
import { createRuntimeEvents } from "@/core/runtime/events";
import { tunnelEventsToken } from "@/core/security";
import { partialFake } from "@/test-support/partial-fake";

import type { RelayWorker } from "./relay-harness";
import {
	callback,
	KEY,
	SAFARICOM_IP,
	respond,
	startOrigin,
	startWorker,
	STK_PATH,
	readUntil,
	until,
} from "./relay-harness";

type Logged = { level: string; message: string };

const makeCtx = (baseURL = "http://localhost:3000") => {
	const logged: Logged[] = [];
	const log = (level: string) => (message: string) => {
		logged.push({ level, message });
	};
	const ctx = partialFake<SenlyPluginContext>({
		pluginId: "tunnel",
		namespace: "tunnel",
		appName: "My App!",
		baseURL,
		version: "2026-11-26",
		options: {},
		runtimeEvents: createRuntimeEvents(),
		logger: {
			info: log("info"),
			warn: log("warn"),
			error: log("error"),
			debug: log("debug"),
		},
	});
	return { ctx, logged };
};

const ENV_KEYS = [
	"SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID",
	"SENLY_TUNNEL_CLOUDFLARE_TOKEN",
	"SENLY_TUNNEL_CLOUDFLARE_HOSTNAME",
	"SENLY_TUNNEL_CLOUDFLARE_WORKER_NAME",
	"SENLY_STUDIO",
	"SENLY_INTROSPECT",
	"NODE_ENV",
] as const;

const readStatus = async (plugin: CloudflarePlugin) => {
	const tree = plugin.endpoints?.();
	if (!tree) throw new Error("missing tunnel endpoints");
	return tree.status({
		headers: new Headers(),
		context: { options: { version: "2026-11-26" } },
	});
};

describe("tunnel plugin", () => {
	const savedEnv: Record<string, string | undefined> = {};
	const cleanups: Array<() => Promise<void> | void> = [];
	const provision = vi.fn<typeof provisionRelay>();
	const tunnelPlugin = () => createTunnelPlugin({ provision });

	beforeEach(() => {
		for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
		process.env.NODE_ENV = "development";
		process.env.SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID = "acct1";
		process.env.SENLY_TUNNEL_CLOUDFLARE_TOKEN = "tok";
		process.env.SENLY_TUNNEL_CLOUDFLARE_HOSTNAME = "senly.myapp.dev";
		delete process.env.SENLY_TUNNEL_CLOUDFLARE_WORKER_NAME;
		delete process.env.SENLY_STUDIO;
		delete process.env.SENLY_INTROSPECT;
	});

	afterEach(async () => {
		for (const key of ENV_KEYS) {
			const restored = savedEnv[key];
			if (restored === undefined) delete process.env[key];
			else process.env[key] = restored;
		}
		for (const relay of runningRelays().values()) await relay.stop();
		runningRelays().clear();
		for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
		provision.mockReset();
	});

	const provisioned = (worker: RelayWorker): RelayProvisionResult => ({
		url: worker.url.origin,
		hostname: "senly.myapp.dev",
		workerName: "senly-my-app",
		relayKey: KEY,
		uploaded: true,
		record: "migrated",
		route: "created",
	});

	const startWorkerAndOrigin = async () => {
		const worker = await startWorker({ expose: "app" });
		cleanups.push(() => worker.dispose());
		const app = await startOrigin(respond(200, "{}"));
		cleanups.push(() => app.close());
		return { worker, app };
	};

	it("slugifies the app name for the default Worker name", () => {
		expect(slugifyAppName("My App!")).toBe("my-app");
		expect(slugifyAppName("   ")).toBe("app");
	});

	it("only replaces the origin in development test mode with the tunnel installed", () => {
		const url = "https://billing.example.test/custom/billing";
		const plugins = [tunnelPlugin()];
		expect(providerCallbackBase(url, "test", plugins)).toBe(
			"https://senly.myapp.dev/custom/billing",
		);
		expect(providerCallbackBase(url, "live", plugins)).toBe(url);
		expect(providerCallbackBase(url, "test", [])).toBe(url);
		process.env.NODE_ENV = "production";
		expect(providerCallbackBase(url, "test", plugins)).toBe(url);
	});
	it.each([
		"https://example.test",
		"example.test:8443",
		"example.test/path",
		"user@example.test",
		"127.0.0.1",
		"example.test?secret",
	])(
		"refuses invalid tunnel hostname %s before publishing callback URLs",
		(value) => {
			process.env.SENLY_TUNNEL_CLOUDFLARE_HOSTNAME = value;
			expect(() => resolveTunnelConfig("My App!")).toThrow(/DNS hostname/);
			expect(() =>
				providerCallbackBase("http://localhost:3000", "test", [tunnelPlugin()]),
			).toThrow(/DNS hostname/);
		},
	);

	it("rejects missing environment variables by name", () => {
		delete process.env.SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID;
		delete process.env.SENLY_TUNNEL_CLOUDFLARE_TOKEN;

		expect(() => resolveTunnelConfig("My App!")).toThrow(
			/SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID, SENLY_TUNNEL_CLOUDFLARE_TOKEN/,
		);
	});

	it("names the Worker after the app and the hostname unless SENLY_TUNNEL_CLOUDFLARE_WORKER_NAME is set", () => {
		expect(resolveTunnelConfig("My App!")).toMatchObject({
			accountId: "acct1",
			hostname: "senly.myapp.dev",
			workerName: "senly-my-app-senly-myapp-dev",
			tunnelName: "senly-my-app",
		});

		process.env.SENLY_TUNNEL_CLOUDFLARE_WORKER_NAME = "billing-relay";

		expect(resolveTunnelConfig("My App!")).toMatchObject({
			workerName: "billing-relay",
			tunnelName: "billing-relay",
		});
	});

	it("gives two hostnames of one app two Worker names", () => {
		const first = resolveTunnelConfig("My App!").workerName;
		process.env.SENLY_TUNNEL_CLOUDFLARE_HOSTNAME = "other.myapp.dev";

		expect(resolveTunnelConfig("My App!").workerName).not.toBe(first);
	});

	it("keeps a long Worker name within 63 characters and unique per hostname", () => {
		process.env.SENLY_TUNNEL_CLOUDFLARE_HOSTNAME =
			"payments-development-environment.team-billing-platform.example.com";
		const first = resolveTunnelConfig(
			"A Very Long Application Name",
		).workerName;
		process.env.SENLY_TUNNEL_CLOUDFLARE_HOSTNAME =
			"payments-development-environment.team-billing-platform.example.org";
		const second = resolveTunnelConfig(
			"A Very Long Application Name",
		).workerName;

		expect(first.length).toBeLessThanOrEqual(63);
		expect(first).toMatch(/^[a-z0-9-]+$/);
		expect(second).not.toBe(first);
	});

	it("queues only scoped events with an explicit relay policy and replays their exact tokens", async () => {
		const prefix = "/api/billing/scopes/abcd/providers/";
		const routes = ["mobile/stk", "mobile/reversal", "cards/webhook"];
		const app = await startOrigin(respond(200, "{}"));
		cleanups.push(() => app.close());
		const { ctx } = makeCtx(app.url + "/api/billing");
		const callbacks = routes.map((route) => ({
			providerId: route.startsWith("mobile/") ? "mobile" : "paystack",
			relay: route.startsWith("mobile/")
				? {
						delivery: "queue" as const,
						allowedIps: [SAFARICOM_IP],
						responseBody: '{"queued":true}',
					}
				: { delivery: "forward" as const },
			kind: "event" as const,
			mode: "test" as const,
			url: "https://senly.myapp.dev" + prefix + route,
		}));
		provision.mockImplementation(async ({ callbacks }) => {
			const worker = await startWorker({ callbacks });
			cleanups.push(() => worker.dispose());
			const offline = await callback(worker, prefix + "cards/webhook", {
				event: "test",
			});
			expect(offline.status).toBe(503);
			const denied = await callback(
				worker,
				prefix + "mobile/stk?t=bad",
				{},
				"203.0.113.77",
			);
			expect(denied.status).toBe(403);
			for (const path of routes.slice(0, 2)) {
				const accepted = await callback(worker, prefix + path + "?t=a%2Bb", {
					path,
				});
				expect(accepted.status).toBe(200);
				expect(await accepted.json()).toEqual({ queued: true });
			}
			return provisioned(worker);
		});
		const plugin = tunnelPlugin();
		await plugin.init?.({ ...ctx, providerCallbacks: callbacks });
		expect(await readStatus(plugin)).toMatchObject({ state: "connected" });
		await until(() => app.requests.length === 2);
		expect(app.requests.map((r) => r.url).sort()).toEqual(
			routes
				.slice(0, 2)
				.map((path) => prefix + path + "?t=a%2Bb")
				.sort(),
		);
	});

	it("refuses startup when configured payment callbacks depend on a failed tunnel", async () => {
		const { ctx } = makeCtx();
		provision.mockRejectedValue(new Error("Relay unavailable"));
		const plugin = tunnelPlugin();
		await expect(
			plugin.init?.({
				...ctx,
				providerCallbacks: [
					{
						providerId: "paystack",
						relay: { delivery: "forward" },
						mode: "test",
						kind: "event",
						url: "https://senly.myapp.dev/providers/cards/webhook",
					},
				],
			}),
		).rejects.toThrow(/Relay unavailable/);
		expect(await readStatus(plugin)).toMatchObject({ state: "error" });
	});

	it("deploys for the app's base path, connects, and reports status and the event stream", async () => {
		const { worker, app } = await startWorkerAndOrigin();
		provision.mockResolvedValue(provisioned(worker));
		const { ctx, logged } = makeCtx(`${app.url}/api/senly`);
		const events: Array<{ type: string; data: unknown }> = [];
		ctx.runtimeEvents.subscribe((event) => events.push(event));
		const plugin = tunnelPlugin();

		await plugin.init?.(ctx);

		expect(provision).toHaveBeenCalledWith({
			config: expect.objectContaining({
				workerName: "senly-my-app-senly-myapp-dev",
			}),
			callbacks: [],
			expose: "callbacks",
		});
		expect(events).toContainEqual(
			expect.objectContaining({
				type: "tunnel.connected",
				data: { url: worker.url.origin },
			}),
		);
		expect(logged.map((entry) => entry.message)).toEqual(
			expect.arrayContaining([
				"Uploaded the relay Worker senly-my-app to Cloudflare.",
				"Moved senly.myapp.dev from the old Cloudflare tunnel to the relay Worker.",
				`Tunnel connected: ${worker.url.origin}`,
			]),
		);
		expect(await readStatus(plugin)).toMatchObject({
			state: "connected",
			url: worker.url.origin,
			workerName: "senly-my-app",
		});

		const tree = plugin.endpoints?.();
		if (!tree) throw new Error("missing tunnel endpoints");
		const stream: unknown = await tree.events({
			headers: new Headers({
				authorization: `Bearer ${tunnelEventsToken("instance-secret")}`,
			}),
			context: {
				secret: "instance-secret",
				runtimeEvents: ctx.runtimeEvents,
				options: { version: "2026-11-26" },
			},
		});
		if (!(stream instanceof Response) || !stream.body) {
			throw new Error("events endpoint did not return a stream");
		}
		const reader = stream.body.getReader();
		const frame = await readUntil(reader, "event: tunnel.connected");
		await reader.cancel();
		expect(frame).toContain("event: tunnel.connected");
		expect(frame).toContain(`"url":"${worker.url.origin}"`);
	});

	it("emits runtime events and log lines for what the Worker saw while the app was down", async () => {
		const { worker, app } = await startWorkerAndOrigin();
		provision.mockResolvedValue(provisioned(worker));
		const before = Date.now();
		await callback(worker, STK_PATH, { id: 1 });
		await callback(worker, STK_PATH, { id: 2 }, "203.0.113.77");
		await worker.request("/pay/abc");
		const { ctx, logged } = makeCtx(app.url);
		const events: Array<{ type: string; data: unknown; timestamp: number }> =
			[];
		ctx.runtimeEvents.subscribe((event) => events.push(event));

		await tunnelPlugin().init?.(ctx);
		await until(() =>
			events.some((event) => event.type === "tunnel.callback_replayed"),
		);

		const types = events.map((event) => event.type);
		expect(types).toEqual(
			expect.arrayContaining([
				"tunnel.callback_refused",
				"tunnel.page_while_down",
				"tunnel.callback_queued",
				"tunnel.callback_replayed",
			]),
		);
		const refused = events.find(
			(event) => event.type === "tunnel.callback_refused",
		);
		expect(refused?.data).toMatchObject({ ip: "203.0.113.77", path: STK_PATH });
		expect(refused?.timestamp).toBeGreaterThanOrEqual(before);
		const replayed = events.find(
			(event) => event.type === "tunnel.callback_replayed",
		);
		expect(replayed?.data).toMatchObject({ path: STK_PATH, kind: "stk" });
		// SAFETY: tunnel.callback_replayed event data always carries an ISO arrivedAt timestamp.
		const replayedData = replayed?.data as { arrivedAt: string } | undefined;
		expect(new Date(replayedData?.arrivedAt ?? "").getTime()).toBeLessThan(
			replayed?.timestamp ?? 0,
		);
		expect(logged).toContainEqual({
			level: "warn",
			message: expect.stringContaining(
				`Refused callback ${STK_PATH} from 203.0.113.77`,
			),
		});
		expect(logged).toContainEqual({
			level: "info",
			message: expect.stringContaining(
				`Replayed callback ${STK_PATH} that first arrived at`,
			),
		});
	});

	it("starts with one warning and an error status with the cause when Cloudflare refuses the token", async () => {
		provision.mockRejectedValue(new Error("Workers Scripts Write missing"));
		const { ctx, logged } = makeCtx();
		const plugin = tunnelPlugin();

		await expect(plugin.init?.(ctx)).resolves.toBeUndefined();

		expect(
			logged.filter((entry) => entry.level === "warn").map((e) => e.message),
		).toEqual([expect.stringContaining("Workers Scripts Write missing")]);
		expect(logged.some((entry) => entry.level === "error")).toBe(false);
		expect(await readStatus(plugin)).toEqual({
			state: "error",
			message: "Workers Scripts Write missing",
		});
	});

	it("starts with one warning and an error status when the network is down", async () => {
		provision.mockRejectedValue(new TypeError("fetch failed"));
		const { ctx, logged } = makeCtx();
		const plugin = tunnelPlugin();

		await expect(plugin.init?.(ctx)).resolves.toBeUndefined();

		expect(logged.filter((entry) => entry.level === "warn")).toHaveLength(1);
		expect(await readStatus(plugin)).toEqual({
			state: "error",
			message: "fetch failed",
		});
	});

	it("stops the previous relay when init runs again in the same process", async () => {
		const { worker, app } = await startWorkerAndOrigin();
		provision.mockResolvedValue(provisioned(worker));

		await tunnelPlugin().init?.(makeCtx(app.url).ctx);
		const first = runningRelays().get("senly-my-app");
		if (!first) throw new Error("expected running relay for senly-my-app");
		const stop = vi.spyOn(first, "stop");
		await tunnelPlugin().init?.(makeCtx(app.url).ctx);

		expect(stop).toHaveBeenCalledTimes(1);
		expect(runningRelays().size).toBe(1);
		expect(runningRelays().get("senly-my-app")).not.toBe(first);
	});

	it("starts with one warning and an error status when the local URL is invalid", async () => {
		const { ctx, logged } = makeCtx("not a url");
		const plugin = tunnelPlugin();

		await expect(plugin.init?.(ctx)).resolves.toBeUndefined();

		expect(provision).not.toHaveBeenCalled();
		const warnings = logged.filter((entry) => entry.level === "warn");
		expect(warnings).toHaveLength(1);
		expect(warnings[0]?.message).toContain(
			"Tunnel plugin needs the app's local URL to forward requests to.",
		);
		expect(await readStatus(plugin)).toEqual({
			state: "error",
			message: expect.stringContaining("needs the app's local URL"),
		});
	});

	it("does nothing outside development", async () => {
		process.env.NODE_ENV = "production";

		await tunnelPlugin().init?.(makeCtx().ctx);

		expect(provision).not.toHaveBeenCalled();
	});

	it.each(["SENLY_STUDIO", "SENLY_INTROSPECT"])(
		"deploys and connects nothing when %s=1",
		async (flag) => {
			process.env[flag] = "1";
			const { ctx } = makeCtx();
			const events: Array<{ type: string }> = [];
			ctx.runtimeEvents.subscribe((event) => events.push(event));
			const plugin = tunnelPlugin();

			await plugin.init?.(ctx);

			expect(provision).not.toHaveBeenCalled();
			expect(events).toEqual([]);
			expect(await readStatus(plugin)).toEqual({ state: "disabled" });
		},
	);
});
