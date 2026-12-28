import { createTunnelTracker } from "@senly/machines/tunnel/tunnel.machine";
import { trimTrailing } from "@senly/shared";
import { getEnvVar, isStudioRun } from "@senly/std-env";

import { createPaymentEndpoint } from "@/core/api";
import { collectPluginCallbackIntake } from "@/core/plugins/callback-intake";
import {
	defineSenlyPlugin,
	type SenlyPluginContext,
} from "@/core/plugins/types";

import { startRelay } from "./client";
import { runningRelays } from "./connectors";
import { createTunnelEventsEndpoint } from "./events";
import { reportRelayNotice } from "./notices";
import {
	provisionRelay,
	resolveTunnelConfig,
	tunnelPluginEnabled,
} from "./reconcile";
import type { RelayCallback } from "./worker/protocol";

export { checkTunnelPermission } from "./cloudflare";
export type { TunnelPermissionCheck } from "./cloudflare";

export type CloudflarePluginOptions = {
	/** Expose only registered callbacks by default. Choose app to publish the development server. */
	readonly expose?: "callbacks" | "app";
};

export type CloudflarePlugin = ReturnType<typeof cloudflare>;

export type TunnelPluginDependencies = {
	provision: typeof provisionRelay;
};

const needsTunnel = (ctx: SenlyPluginContext) =>
	ctx.providerCallbacks?.some((callback) => callback.mode === "test");

const relayCallbacks = (
	ctx: SenlyPluginContext,
	hostname: string,
): RelayCallback[] => {
	const prefix = trimTrailing(new URL(ctx.baseURL).pathname, "/") + "/";
	const callbacks: RelayCallback[] = [];
	for (const callback of ctx.providerCallbacks ?? []) {
		if (callback.mode !== "test") continue;
		const target = new URL(callback.url);
		if (
			target.origin !== "https://" + hostname ||
			!target.pathname.startsWith(prefix) ||
			target.username ||
			target.password ||
			target.search ||
			target.hash
		)
			throw new Error(
				"The tunnel configuration changed during startup. Restart the app.",
			);
		callbacks.push({
			path: target.pathname,
			kind: callback.kind,
			relay: callback.relay,
		});
	}
	for (const { path, relay } of collectPluginCallbackIntake(
		ctx.options.plugins,
	)) {
		callbacks.push({
			path: prefix + path,
			kind: "event",
			relay: relay
				? { delivery: "queue", label: "plugin", ...relay }
				: { delivery: "forward", label: "plugin" },
		});
	}
	return callbacks;
};

export const createTunnelPlugin = (
	{ provision }: TunnelPluginDependencies,
	{ expose = "callbacks" }: CloudflarePluginOptions = {},
) => {
	const tunnel = createTunnelTracker();

	const statusEndpoint = () =>
		createPaymentEndpoint(
			"/tunnel/status",
			{
				method: "GET",
				operationId: "retrieveTunnelStatus",
				metadata: {
					public: true,
					openapi: {
						description:
							"Dev-only: current state of the Cloudflare Worker relay that carries payment callbacks and other requests to the local app. A connected status holds the public URL, the Worker name and the hostname.",
						responses: {
							"200": {
								description: "Tunnel status",
							},
						},
					},
				},
			},
			async (ctx) => ctx.json(tunnel.status()),
		);

	const connect = async (ctx: SenlyPluginContext) => {
		if (!URL.canParse(ctx.baseURL)) {
			throw new Error(
				"Tunnel plugin needs the app's local URL to forward requests to. Set SENLY_URL or baseURL in createSenly, such as http://localhost:3000.",
			);
		}
		const { origin } = new URL(ctx.baseURL);
		const config = resolveTunnelConfig(ctx.appName);
		const provisioned = await provision({
			config,
			callbacks: relayCallbacks(ctx, config.hostname),
			expose,
		});
		if (provisioned.uploaded) {
			ctx.logger.info(
				`Uploaded the relay Worker ${provisioned.workerName} to Cloudflare.`,
			);
		}
		if (provisioned.record === "migrated") {
			ctx.logger.info(
				`Moved ${provisioned.hostname} from the old Cloudflare tunnel to the relay Worker.`,
			);
		}

		const connection = {
			url: provisioned.url,
			workerName: provisioned.workerName,
			hostname: provisioned.hostname,
		};
		const relays = runningRelays();
		const previous = relays.get(provisioned.workerName);
		const relay = startRelay({
			url: provisioned.url,
			key: provisioned.relayKey,
			origin,
			logger: ctx.logger,
			onDisconnected: (retryInMs) => {
				tunnel.send({ type: "DISCONNECTED" });
				ctx.runtimeEvents.emit({
					type: "tunnel.disconnected",
					data: { url: provisioned.url, retryInMs },
				});
			},
			onConnected: () => {
				tunnel.send({ type: "CONNECTED", connection });
				ctx.runtimeEvents.emit({
					type: "tunnel.connected",
					data: { url: provisioned.url },
				});
				ctx.logger.info(`Tunnel connected: ${provisioned.url}`);
			},
			onFailed: (message) => tunnel.send({ type: "FAILED", message }),
			onNotice: (notice) => {
				const report = reportRelayNotice(notice);
				ctx.logger[report.level](report.message);
				ctx.runtimeEvents.emit({
					type: report.type,
					data: report.data,
					timestamp: report.timestamp,
				});
			},
		});
		relays.set(provisioned.workerName, relay);
		await previous?.stop();

		try {
			if ((await relay.ready) === "stopped")
				throw new Error(
					"Tunnel connection stopped before it connected: a newer start of the app replaced it.",
				);
		} catch (error) {
			if (needsTunnel(ctx)) {
				if (relays.get(provisioned.workerName) === relay)
					relays.delete(provisioned.workerName);
				await relay.stop();
			}
			throw error;
		}
	};

	return defineSenlyPlugin({
		id: "tunnel",
		endpoints: () => ({
			status: statusEndpoint(),
			events: createTunnelEventsEndpoint(() => {
				const status = tunnel.status();
				return status.state === "connected" ? status.url : undefined;
			}),
		}),
		init: async (ctx) => {
			if (!tunnelPluginEnabled()) {
				ctx.logger.info(
					"Tunnel plugin disabled outside development. Payment callbacks use the configured public URL.",
				);
				return;
			}
			if (isStudioRun() || getEnvVar("SENLY_INTROSPECT") === "1") {
				return;
			}

			tunnel.send({ type: "START" });
			try {
				await connect(ctx);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				tunnel.send({ type: "FAILED", message });
				const warning = `The development tunnel did not start. ${message}`;
				if (needsTunnel(ctx)) throw new Error(warning, { cause: error });
				ctx.logger.warn(warning);
			}
		},
	});
};

/** Gives test callbacks a public HTTPS URL during development. */
export const cloudflare = (options: CloudflarePluginOptions = {}) =>
	createTunnelPlugin({ provision: provisionRelay }, options);
