import type { PaymentContext } from "@/core/types/context";

export const trackTunnelURL = (
	ctx: Pick<PaymentContext, "runtimeEvents" | "tunnelURL">,
): (() => void) =>
	ctx.runtimeEvents.subscribe((event) => {
		if (event.type === "tunnel.connected") {
			// SAFETY: the url is read optionally and used only once it is a non-empty string.
			const url = (event.data as { url?: string } | null)?.url;
			if (typeof url === "string" && url.length > 0) {
				ctx.tunnelURL = url;
			}
		}
		if (event.type === "tunnel.disconnected") {
			ctx.tunnelURL = "";
		}
	});
