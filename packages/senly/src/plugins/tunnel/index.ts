import { createTunnelTracker } from "@senly/machines/tunnel/tunnel.machine";
import { getEnvVar, isStudioRun } from "@senly/std-env";

import { createPaymentEndpoint } from "@/core/api";
import {
	defineSenlyPlugin,
	type SenlyPluginContext,
} from "@/core/plugins/types";

import { resolveCloudflaredBinary, startConnector } from "./cloudflared";
import { runningConnectors } from "./connectors";
import { createTunnelEventsEndpoint } from "./events";
import type { TunnelProvisionResult } from "./reconcile";
import {
	provisionTunnel,
	resolveTunnelConfig,
	tunnelPluginEnabled,
} from "./reconcile";

/** Takes no options; configuration comes from environment variables. */
export type CloudflarePluginOptions = Record<string, never>;

export type CloudflarePlugin = ReturnType<typeof cloudflare>;

/** Dev-only Cloudflare tunnel that gives callbacks a public URL; a no-op in production. */
export const cloudflare = (_options: CloudflarePluginOptions = {}) => {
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
							"Dev-only: current state of the Cloudflare tunnel used for Daraja callbacks.",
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
				"Tunnel plugin needs the app's local URL to forward callbacks to. Set SENLY_URL or baseURL in createSenly, such as http://localhost:3000.",
			);
		}
		const { origin, pathname: basePath } = new URL(ctx.baseURL);
		const config = resolveTunnelConfig(ctx.appName);
		const provisioned: TunnelProvisionResult = await provisionTunnel({
			config,
		});

		const binary = await resolveCloudflaredBinary();
		const connection = {
			url: provisioned.url,
			tunnelId: provisioned.tunnelId,
			hostname: provisioned.hostname,
		};
		const connectors = runningConnectors();
		const previous = connectors.get(provisioned.tunnelId);
		const connector = startConnector({
			binary,
			token: provisioned.connectorToken,
			origin,
			basePath,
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
		});
		connectors.set(provisioned.tunnelId, connector);
		await previous?.stop();

		if ((await connector.ready) === "stopped") {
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
				tunnel.send({
					type: "FAILED",
					message: error instanceof Error ? error.message : String(error),
				});
				throw error;
			}
		},
	});
};
