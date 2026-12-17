import { createTunnelTracker } from "@senly/machines/tunnel/tunnel.machine";
import { getEnvVar, isStudioRun } from "@senly/std-env";

import { createPaymentEndpoint } from "@/core/api";
import { collectPluginCallbackIntakePaths } from "@/core/plugins/callback-intake";
import {
	defineSenlyPlugin,
	type SenlyPluginContext,
} from "@/core/plugins/types";
import { darajaOptions } from "@/core/providers/daraja/settings";

import { startRelay } from "./client";
import { runningRelays } from "./connectors";
import { createTunnelEventsEndpoint } from "./events";
import { reportRelayNotice } from "./notices";
import {
	provisionRelay,
	resolveTunnelConfig,
	tunnelPluginEnabled,
} from "./reconcile";

export { checkTunnelPermission } from "./cloudflare";
export type { TunnelPermissionCheck } from "./cloudflare";

/** Takes no options; configuration comes from environment variables. */
export type CloudflarePluginOptions = Record<string, never>;

export type CloudflarePlugin = ReturnType<typeof cloudflare>;

export type TunnelPluginDependencies = {
	provision: typeof provisionRelay;
};

export const createTunnelPlugin = ({ provision }: TunnelPluginDependencies) => {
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
							"Dev-only: current state of the Cloudflare Worker relay that carries Daraja callbacks and other requests to the local app. A connected status holds the public URL, the Worker name and the hostname.",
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
		const { origin, pathname: basePath } = new URL(ctx.baseURL);
		const config = resolveTunnelConfig(ctx.appName);
		const extraCallbackPaths = collectPluginCallbackIntakePaths(
			ctx.options.plugins,
		);
		const provisionInput: Parameters<typeof provision>[0] = {
			config,
			basePath,
			extraAllowedIps: darajaOptions().callbackSourceIps,
		};
		if (extraCallbackPaths.length > 0) {
			provisionInput.extraCallbackPaths = extraCallbackPaths;
		}
		const provisioned = await provision(provisionInput);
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

		if ((await relay.ready) === "stopped") {
			ctx.logger.warn(
				"Tunnel connection stopped before it connected: a newer start of the app replaced it.",
			);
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
					"Tunnel plugin disabled outside development; Daraja callbacks will use the configured public URL.",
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
				ctx.logger.warn(
					`The development tunnel did not start, so Daraja callbacks cannot reach this app: ${message}`,
				);
			}
		},
	});
};

/** Dev-only Cloudflare Worker relay that gives the whole app a public URL, including Daraja callbacks. It does nothing in production. */
export const cloudflare = (_options: CloudflarePluginOptions = {}) =>
	createTunnelPlugin({ provision: provisionRelay });
