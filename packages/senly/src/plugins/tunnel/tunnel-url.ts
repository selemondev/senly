import { isIP } from "node:net";

import { ENV, getEnvVar, isDevelopment } from "@senly/std-env";
import * as z from "zod";

import type { PaymentContext } from "@/core/types/context";

class InvalidTunnelHostnameError extends TypeError {
	readonly code = "INVALID_TUNNEL_HOSTNAME";
}

export type CloudflarePluginOptions =
	| {
			readonly hostname: string;
			readonly owner?: string;
			readonly studio?: never;
			readonly callbacks?: never;
			readonly expose?: never;
	  }
	| {
			readonly hostname?: never;
			readonly owner?: never;
			readonly studio?: { readonly hostname: string; readonly owner?: string };
			readonly callbacks?: { readonly hostname: string };
			readonly expose?: "callbacks";
	  };

function dnsHostname(host: string | undefined, setting: string) {
	if (
		!host ||
		!z.hostname().safeParse(host).success ||
		!host.includes(".") ||
		isIP(host) ||
		URL.parse("https://" + host)?.hostname !== host.toLowerCase()
	)
		throw new InvalidTunnelHostnameError(
			`Set ${setting} to a DNS hostname without a scheme, path or port.`,
		);
	return host.toLowerCase();
}

export function tunnelHostname(host = ENV.SENLY_TUNNEL_CLOUDFLARE_HOSTNAME) {
	return dnsHostname(host, "SENLY_TUNNEL_CLOUDFLARE_HOSTNAME");
}

export function cloudflareSettings(options: CloudflarePluginOptions) {
	if (options.expose !== undefined && options.expose !== "callbacks")
		throw new TypeError(
			"The Cloudflare plugin exposes only registered callbacks.",
		);
	const shared =
		options.hostname ??
		(options.studio || options.callbacks
			? undefined
			: getEnvVar("SENLY_CLOUDFLARE_HOSTNAME"));
	if (shared !== undefined && (options.studio || options.callbacks))
		throw new TypeError(
			"Choose a single hostname or separate Studio and callback settings.",
		);
	if (options.owner !== undefined && shared === undefined)
		throw new TypeError("Set hostname alongside owner.");
	const host =
		shared === undefined ? undefined : dnsHostname(shared, "hostname");
	const callbackHost =
		host ?? options.callbacks?.hostname ?? ENV.SENLY_TUNNEL_CLOUDFLARE_HOSTNAME;
	const studioHost =
		host ??
		options.studio?.hostname ??
		getEnvVar("SENLY_CLOUDFLARE_STUDIO_HOSTNAME");
	const callbacks =
		callbackHost || options.callbacks
			? Object.freeze({ hostname: tunnelHostname(callbackHost) })
			: undefined;
	const owner =
		options.owner ??
		options.studio?.owner ??
		getEnvVar("SENLY_CLOUDFLARE_STUDIO_OWNER");
	const studio =
		studioHost || options.studio
			? Object.freeze({
					hostname: dnsHostname(studioHost, "SENLY_CLOUDFLARE_STUDIO_HOSTNAME"),
					...(owner && { owner: z.email().parse(owner.trim()).toLowerCase() }),
				})
			: undefined;
	if (!host && studio && studio.hostname === callbacks?.hostname)
		throw new TypeError(
			"Studio and payment callbacks need separate Cloudflare hostnames.",
		);
	return Object.freeze({
		...(studio && { studio }),
		...(callbacks && { callbacks }),
	});
}

export function providerCallbackBase(
	baseURL: string,
	mode: "test" | "live",
	plugins?: readonly { id: string; cloudflare?: CloudflarePluginOptions }[],
) {
	if (!baseURL || mode !== "test" || !isDevelopment()) return baseURL;
	const plugin = plugins?.find((p) => p.id === "tunnel");
	if (!plugin || (plugin.cloudflare?.studio && !plugin.cloudflare.callbacks))
		return baseURL;
	const local = new URL(baseURL);
	if (local.username || local.password || local.search || local.hash)
		throw new Error(
			"Use a billing URL without credentials, query or fragment.",
		);
	return (
		"https://" +
		tunnelHostname(
			plugin.cloudflare?.hostname ?? plugin.cloudflare?.callbacks?.hostname,
		) +
		local.pathname
	);
}

const tunnelConnectedDataSchema = z.object({
	url: z.string().min(1),
});

export const trackTunnelURL = (
	ctx: Pick<PaymentContext, "runtimeEvents" | "tunnelURL">,
): (() => void) =>
	ctx.runtimeEvents.subscribe((event) => {
		if (event.type === "tunnel.connected") {
			const parsed = tunnelConnectedDataSchema.safeParse(event.data);
			if (parsed.success) {
				ctx.tunnelURL = parsed.data.url;
			}
		}
	});
