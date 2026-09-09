import { createPaymentEndpoint } from "@/core/api";
import { defineSenlyPlugin } from "@/core/plugins/types";

import { resolveCloudflaredBinary, startConnector } from "./cloudflared";
import type { TunnelProvisionResult } from "./reconcile";
import {
	provisionTunnel,
	resolveTunnelConfig,
	tunnelPluginEnabled,
} from "./reconcile";

/**
 * Options accepted by the cloudflare() plugin factory. Deliberately empty:
 * all configuration arrives via environment variables so instances stay
 * config-identical across machines. Reserved for future overrides (e.g.
 * injecting a fetch client for tests).
 */
export type CloudflarePluginOptions = Record<string, never>;

/**
 * The tunnel plugin instance returned by cloudflare(). Status is per
 * instance, read through the `tunnel/status` endpoint.
 */
export type CloudflarePlugin = ReturnType<typeof cloudflare>;

/**
 * Dev-only Cloudflare tunnel plugin.
 *
 * Provisions a persistent named tunnel in the merchant's own Cloudflare
 * account, runs a supervised `cloudflared` connector, and announces the
 * public URL on the runtime bus as `tunnel.connected` — the event core
 * already mirrors onto `ctx.tunnelURL` so Daraja callback registration picks
 * it up. In production the plugin is a no-op; callbacks use the merchant's
 * real public URL (`ENV.SENLY_URL`).
 */
export const cloudflare = (_options: CloudflarePluginOptions = {}) => {
	// Status lives in the closure so parallel senly instances (tests, hosted
	// multi-tenant apps) never observe each other's tunnel.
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
			const config = resolveTunnelConfig(ctx.appName);
			const provisioned: TunnelProvisionResult = await provisionTunnel({
				config,
			});

			const binary = await resolveCloudflaredBinary();
			const connector = startConnector({
				binary,
				token: provisioned.connectorToken,
				logger: ctx.logger,
			});

			await connector.ready;

			status = {
				state: "connected",
				url: provisioned.url,
				tunnelId: provisioned.tunnelId,
				hostname: provisioned.hostname,
			};

			// Core subscribes to this exact event and mirrors `data.url` onto
			// `ctx.tunnelURL`, which `resolveCallbackUrl` consumes when building
			// Daraja CallBackURLs in development.
			ctx.runtimeEvents.emit({
				type: "tunnel.connected",
				data: { url: provisioned.url },
			});
			ctx.logger.info(`Tunnel connected: ${provisioned.url}`);

			process.on("exit", () => {
				void connector.stop();
			});
		},
	});
};
