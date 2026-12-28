import { isIP } from "node:net";

import { ENV, isDevelopment } from "@senly/std-env";
import * as z from "zod";

import type { PaymentContext } from "@/core/types/context";

class InvalidTunnelHostnameError extends TypeError {
	readonly code = "INVALID_TUNNEL_HOSTNAME";
}

export function tunnelHostname() {
	const host = ENV.SENLY_TUNNEL_CLOUDFLARE_HOSTNAME;
	if (
		!host ||
		!z.hostname().safeParse(host).success ||
		!host.includes(".") ||
		isIP(host) ||
		URL.parse("https://" + host)?.hostname !== host.toLowerCase()
	)
		throw new InvalidTunnelHostnameError(
			"Set SENLY_TUNNEL_CLOUDFLARE_HOSTNAME to a DNS hostname without a scheme, path or port.",
		);
	return host.toLowerCase();
}

export function providerCallbackBase(
	baseURL: string,
	mode: "test" | "live",
	plugins?: readonly { id: string }[],
) {
	if (
		!baseURL ||
		mode !== "test" ||
		!isDevelopment() ||
		!plugins?.some((p) => p.id === "tunnel")
	)
		return baseURL;
	const local = new URL(baseURL);
	if (local.username || local.password || local.search || local.hash)
		throw new Error(
			"Use a billing URL without credentials, query or fragment.",
		);
	return "https://" + tunnelHostname() + local.pathname;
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
