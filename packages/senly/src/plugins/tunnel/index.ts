import { createPaymentEndpoint } from "@/core/api";
import { defineSenlyPlugin } from "@/core/plugins/types";

import type { Connector } from "./cloudflared";
import { resolveCloudflaredBinary, startConnector } from "./cloudflared";
import { createTunnelEventsEndpoint } from "./events";
import type { TunnelProvisionResult } from "./reconcile";
import {
	provisionTunnel,
	resolveTunnelConfig,
	tunnelPluginEnabled,
} from "./reconcile";

/** Empty on purpose: configuration comes from environment variables so instances match across machines. */
export type CloudflarePluginOptions = Record<string, never>;

export type CloudflarePlugin = ReturnType<typeof cloudflare>;

// `bun --hot` and other in-process reloads re-run init with fresh modules; only globalThis survives them.
const CONNECTORS = Symbol.for("senly.tunnel.connectors");

const runningConnectors = (): Map<string, Connector> => {
	const scope = globalThis as typeof globalThis & {
		[CONNECTORS]?: Map<string, Connector>;
	};
	if (scope[CONNECTORS]) return scope[CONNECTORS];
	const connectors = new Map<string, Connector>();
	scope[CONNECTORS] = connectors;
	process.on("exit", () => {
		for (const connector of connectors.values()) void connector.stop();
	});
	return connectors;
};

/** Dev-only Cloudflare tunnel that gives callbacks a public URL; a no-op in production, where callbacks use `ENV.SENLY_URL`. */
export const cloudflare = (_options: CloudflarePluginOptions = {}) => {
	// Status lives in the closure so parallel instances never see each other's tunnel.
	type TunnelStatus =
		| { state: "disabled" }
		| { state: "connecting" }
		| { state: "connected"; url: string; tunnelId: string; hostname: string }
		| { state: "error"; message: string };

	let status: TunnelStatus = { state: "disabled" };

	const statusEndpoint = () =>
		createPaymentEndpoint(
			"/tunnel/status",
			{
				method: "GET",
				operationId: "retrieveTunnelStatus",
				metadata: {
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
			async (ctx) => ctx.json(status),
		);

	return defineSenlyPlugin({
		id: "tunnel",
		endpoints: () => ({
			status: statusEndpoint(),
			events: createTunnelEventsEndpoint(() =>
				status.state === "connected" ? status.url : undefined,
			),
		}),
		init: async (ctx) => {
			if (!tunnelPluginEnabled()) {
				status = { state: "disabled" };
				ctx.logger.info(
					"Tunnel plugin disabled outside development; Daraja callbacks will use the configured public URL.",
				);
				return;
			}

			status = { state: "connecting" };
			if (!URL.canParse(ctx.baseURL)) {
				throw new Error(
					"Tunnel plugin needs the app's local URL to forward callbacks to. Set SENLY_URL or baseURL in createSenly, such as http://localhost:3000.",
				);
			}
			const origin = new URL(ctx.baseURL).origin;
			const config = resolveTunnelConfig(ctx.appName);
			const provisioned: TunnelProvisionResult = await provisionTunnel({
				config,
			});

			const binary = await resolveCloudflaredBinary();
			const connectors = runningConnectors();
			await connectors.get(provisioned.tunnelId)?.stop();
			const connector = startConnector({
				binary,
				token: provisioned.connectorToken,
				origin,
				logger: ctx.logger,
			});
			connectors.set(provisioned.tunnelId, connector);

			await connector.ready;

			status = {
				state: "connected",
				url: provisioned.url,
				tunnelId: provisioned.tunnelId,
				hostname: provisioned.hostname,
			};

			// Core copies `data.url` onto `ctx.tunnelURL`, which builds Daraja callback URLs in development.
			ctx.runtimeEvents.emit({
				type: "tunnel.connected",
				data: { url: provisioned.url },
			});
			ctx.logger.info(`Tunnel connected: ${provisioned.url}`);
		},
	});
};
