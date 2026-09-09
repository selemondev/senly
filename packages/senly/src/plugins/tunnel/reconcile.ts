import { ENV, isDevelopment } from "@senly/std-env";

import type { CloudflareClient } from "./cloudflare";
import { createCloudflareClient } from "./cloudflare";

/**
 * Stateless reconcile: derive everything from deterministic identifiers and
 * the Cloudflare API on every boot. Cloudflare is the source of truth —
 * nothing is persisted locally, so a wiped database or a lost file changes
 * nothing. The tunnel object is permanent, which is what pins the URL.
 */

export type TunnelConfig = {
	accountId: string;
	apiToken: string;
	hostname: string;
	tunnelName: string;
};

export type TunnelProvisionResult = {
	url: string;
	tunnelId: string;
	hostname: string;
	/** Connector token for `cloudflared tunnel run --token`. */
	connectorToken: string;
};

export const slugifyAppName = (appName: string): string =>
	appName
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "") || "app";

export const resolveTunnelConfig = (appName: string): TunnelConfig => {
	const required = [
		[
			"SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID",
			ENV.SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID,
		],
		["SENLY_TUNNEL_CLOUDFLARE_TOKEN", ENV.SENLY_TUNNEL_CLOUDFLARE_TOKEN],
		["SENLY_TUNNEL_CLOUDFLARE_HOSTNAME", ENV.SENLY_TUNNEL_CLOUDFLARE_HOSTNAME],
	] as const;
	const missing = required.filter(([, value]) => !value);

	if (missing.length > 0) {
		throw new Error(
			`Tunnel plugin is enabled but missing environment variables: ${missing
				.map(([name]) => name)
				.join(", ")}`,
		);
	}

	return {
		accountId: ENV.SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID as string,
		apiToken: ENV.SENLY_TUNNEL_CLOUDFLARE_TOKEN as string,
		hostname: ENV.SENLY_TUNNEL_CLOUDFLARE_HOSTNAME as string,
		tunnelName:
			ENV.SENLY_TUNNEL_CLOUDFLARE_WORKER_NAME ??
			`senly-${slugifyAppName(appName)}`,
	};
};

export const provisionTunnel = async (input: {
	config: TunnelConfig;
	client?: CloudflareClient;
}): Promise<TunnelProvisionResult> => {
	const client =
		input.client ??
		createCloudflareClient({
			accountId: input.config.accountId,
			apiToken: input.config.apiToken,
		});

	const existing = await client.findTunnelByName(input.config.tunnelName);
	const tunnel =
		existing ?? (await client.createTunnel(input.config.tunnelName));
	const connectorToken = await client.getTunnelToken(tunnel.id);
	await client.ensureCname({
		hostname: input.config.hostname,
		tunnelId: tunnel.id,
	});

	return {
		url: `https://${input.config.hostname}`,
		tunnelId: tunnel.id,
		hostname: input.config.hostname,
		connectorToken,
	};
};

export const tunnelPluginEnabled = (): boolean => isDevelopment();
